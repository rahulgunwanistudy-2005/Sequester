import { randomUUID } from "node:crypto";
import {
  chunks,
  limited,
  marks,
  rows,
  setting,
  stamp,
  unpack,
  write,
} from "../../db/sql";
import type { Decision, Device, Match, Tier } from "../../shared/domain";
import { DomainError } from "../../shared/errors";
import type { InventoryPointer } from "../assets/inventory";
import { digest, reading } from "../fda/store";
import { parserVersion } from "../parser/parse";
import { prepareMatch } from "./match";

export function matchProof(match: Match, revision: string) {
  const {
    id,
    assetTag,
    model,
    lot,
    serial,
    mfgDate,
    di,
    packagingDIs,
    manufacturer,
    departmentId,
  } = match.device;
  return digest({
    revision,
    parserVersion,
    tier: match.tier,
    evidence: match.evidence,
    id,
    assetTag,
    model,
    lot,
    serial,
    mfgDate,
    di,
    packagingDIs,
    manufacturer,
    departmentId,
  });
}

export async function matchInventory(number: string) {
  const data = await reading(number);
  const pointer = await setting<InventoryPointer>("inventory");
  const generation = pointer?.generation ?? "";
  const [existing] = await rows<{
    run_id: string;
    revision: string;
    generation: string;
    parser_version: number;
  }>(
    "SELECT run_id,revision,generation,parser_version FROM match_run WHERE number=?",
    number,
  );
  if (
    existing?.generation === generation &&
    existing.revision === data.revision &&
    existing.parser_version === parserVersion
  )
    return false;
  const run = randomUUID();
  const matcher = prepareMatch(data.spec, data.recall);
  const filters = [
    ["model", matcher.models],
    ["di", matcher.dis],
    ["package", matcher.references],
    ["firm", matcher.firm ? [matcher.firm] : []],
  ] as const;
  const selectors = filters.filter(([, values]) => values.length);
  if (generation && selectors.length) {
    const conditions = selectors.map(
      ([, values]) =>
        "(kind=? AND value_key IN (" + marks(values.length) + "))",
    );
    const params = selectors.flatMap(([kind, values]) => [kind, ...values]);
    let after = "";
    while (true) {
      const page = await rows<{ object_id: string; data: Device | string }>(
        `SELECT i.object_id,i.data FROM (
          SELECT DISTINCT object_id FROM device_identity WHERE generation=? AND object_id>? AND (${conditions.join(" OR ")})
          ORDER BY object_id LIMIT 500
         ) hits JOIN device_index i ON i.generation=? AND i.object_id=hits.object_id ORDER BY i.object_id`,
        generation,
        after,
        ...params,
        generation,
      );
      if (!page.length) break;
      const matches = page.flatMap(({ data: value }) => {
        const match = matcher.match(unpack(value));
        return match
          ? [
              [
                number,
                run,
                match.device.id,
                match.tier,
                JSON.stringify(match),
                matchProof(match, data.revision),
              ],
            ]
          : [];
      });
      for (const batch of chunks(matches, 100)) {
        await write(
          "INSERT INTO match_result (number,run_id,object_id,tier,data,proof) VALUES " +
            batch.map(() => "(?,?,?,?,?,?)").join(","),
          ...batch.flat(),
        );
      }
      after = page.at(-1)!.object_id;
      if (page.length < 500) break;
    }
  }
  await write(
    `INSERT INTO match_run (number,run_id,revision,generation,matched_at,parser_version) VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE run_id=VALUES(run_id),revision=VALUES(revision),generation=VALUES(generation),matched_at=VALUES(matched_at),parser_version=VALUES(parser_version)`,
    number,
    run,
    data.revision,
    generation,
    stamp(),
    parserVersion,
  );
  if (existing)
    await write(
      "DELETE FROM match_result WHERE number=? AND run_id NOT IN (?,?)",
      number,
      run,
      existing.run_id,
    );
  return true;
}

interface MatchRow {
  data: string | Match;
  proof: string;
  decision: Decision | null;
}
const activeRows = `FROM match_run r JOIN recall f ON f.number=r.number AND f.revision=r.revision
  JOIN match_result m ON m.number=r.number AND m.run_id=r.run_id
  LEFT JOIN decision d ON d.number=m.number AND d.object_id=m.object_id AND d.proof=m.proof`;

export async function listMatches(
  number: string,
  {
    after = "",
    limit = 100,
    target,
    action,
  }: {
    after?: string;
    limit?: number;
    target?: string;
    action?: boolean;
  } = {},
) {
  const filters = [
    target ? "AND m.object_id=?" : "",
    action
      ? "AND ((m.tier='exact' AND COALESCE(d.decision,'pending')<>'dismissed') OR (m.tier='probable' AND d.decision='confirmed'))"
      : "",
  ].join(" ");
  const found = await rows<MatchRow>(
    `SELECT m.data,m.proof,d.decision ${activeRows} WHERE r.number=? AND r.parser_version=? AND m.object_id>? ${filters} ORDER BY m.object_id ${limited(limit)}`,
    number,
    parserVersion,
    after,
    ...(target ? [target] : []),
  );
  return found.map((row) => ({
    ...unpack(row.data),
    decision: row.decision ?? "pending",
    proof: row.proof,
  }));
}

export async function decide(
  number: string,
  objectId: string,
  decision: "confirmed" | "dismissed",
  actor: string,
) {
  const [match] = await listMatches(number, { target: objectId });
  if (!match || match.tier !== "probable")
    throw new DomainError(
      "conflict",
      "Only a current probable match can be reviewed.",
    );
  await write(
    `INSERT INTO decision (number,object_id,proof,decision,actor,at) VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE proof=VALUES(proof),decision=VALUES(decision),actor=VALUES(actor),at=VALUES(at)`,
    number,
    objectId,
    match.proof,
    decision,
    actor,
    stamp(),
  );
}

export async function matchSummary(number: string) {
  const [run] = await rows<{
    matched_at: string;
    generation: string;
    run_id: string;
  }>(
    "SELECT m.matched_at,m.generation,m.run_id FROM match_run m JOIN recall r ON r.number=m.number AND r.revision=m.revision WHERE m.number=? AND m.parser_version=?",
    number,
    parserVersion,
  );
  const groups = run
    ? await rows<{ tier: Tier; count: number }>(
        "SELECT tier,COUNT(*) AS count FROM match_result WHERE number=? AND run_id=? GROUP BY tier",
        number,
        run.run_id,
      )
    : [];
  const pointer = await setting<InventoryPointer>("inventory");
  return {
    at: run?.matched_at ?? "",
    current: !!run && run.generation === (pointer?.generation ?? ""),
    inventory: pointer?.count ?? 0,
    counts: Object.fromEntries(
      groups.map(({ tier, count }) => [tier, Number(count)]),
    ) as Partial<Record<Tier, number>>,
  };
}
