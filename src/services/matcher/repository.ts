import { randomUUID } from "node:crypto";
import {
  batches,
  chunks,
  limited,
  marks,
  rows,
  setting,
  stamp,
  unpack,
  write,
  writeRows,
} from "../../db/sql";
import type { Decision, Device, Match, Tier } from "../../shared/domain";
import { DomainError } from "../../shared/errors";
import type { InventoryPointer } from "../assets/inventory";
import { digest, readings } from "../fda/store";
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

// A result is out of date when its notice, equipment index or parser moved on.
const outdated =
  "(run.run_id IS NULL OR run.generation<>? OR run.revision<>r.revision OR run.parser_version<>?)";
const currentGeneration = async () =>
  (await setting<InventoryPointer>("inventory"))?.generation ?? "";

/** Lists recent notices, and any with an active campaign, that need matching. */
export async function dueNotices(after: string, since: string, limit: number) {
  const found = await rows<{ number: string }>(
    `SELECT r.number FROM recall r LEFT JOIN campaign c ON c.id=r.number
     LEFT JOIN match_run run ON run.number=r.number
     WHERE r.number>? AND (r.report_date>=? OR c.state IN ('opening','open','closing'))
     AND ${outdated} ORDER BY r.number ${limited(limit)}`,
    after,
    since,
    await currentGeneration(),
    parserVersion,
  );
  return found.map(({ number }) => number);
}

type Matcher = ReturnType<typeof prepareMatch>;
const selectors = (matcher: Matcher) =>
  [
    ...matcher.models.map((key) => ["model", key]),
    ...matcher.dis.map((key) => ["di", key]),
    ...matcher.references.map((key) => ["package", key]),
    ...(matcher.firm ? [["firm", matcher.firm]] : []),
  ] as [string, string][];
const selectorKey = (kind: string, value: string) => kind + ":" + value;

/** Finds the devices that share an identity with any of the given notices. */
async function identityHits(generation: string, matchers: Matcher[]) {
  const wanted = new Map(
    matchers
      .flatMap(selectors)
      .map((entry) => [selectorKey(...entry), entry] as const),
  );
  const hits = new Map<string, string[]>();
  for (const part of chunks([...wanted.values()], 1000)) {
    const kinds = new Map<string, string[]>();
    for (const [kind, value] of part)
      kinds.set(kind, [...(kinds.get(kind) ?? []), value]);
    const conditions = [...kinds.values()]
      .map(
        (values) => "(kind=? AND value_key IN (" + marks(values.length) + "))",
      )
      .join(" OR ");
    const params = [...kinds].flatMap(([kind, values]) => [kind, ...values]);
    let after = ["", "", ""];
    while (true) {
      const page = await rows<{
        kind: string;
        value_key: string;
        object_id: string;
      }>(
        `SELECT kind,value_key,object_id FROM device_identity
         WHERE generation=? AND (${conditions}) AND (kind,value_key,object_id)>(?,?,?)
         ORDER BY kind,value_key,object_id LIMIT 1000`,
        generation,
        ...params,
        ...after,
      );
      for (const { kind, value_key, object_id } of page) {
        const key = selectorKey(kind, value_key);
        const list = hits.get(key);
        if (list) list.push(object_id);
        else hits.set(key, [object_id]);
      }
      const last = page.at(-1);
      if (!last || page.length < 1000) break;
      after = [last.kind, last.value_key, last.object_id];
    }
  }
  return hits;
}

/** Matches notices together, so a group shares its reads and writes. */
export async function matchNotices(numbers: string[]) {
  if (!numbers.length) return 0;
  const generation = await currentGeneration();
  const due = await rows<{
    number: string;
    run_id: string | null;
    size: number;
  }>(
    `SELECT r.number,run.run_id,LENGTH(r.raw_json)+COALESCE(LENGTH(p.spec_json),0) AS size
     FROM recall r LEFT JOIN recall_parse p ON p.number=r.number
     LEFT JOIN match_run run ON run.number=r.number
     WHERE r.number IN (${marks(numbers.length)}) AND ${outdated}`,
    ...numbers,
    generation,
    parserVersion,
  );
  const devices = new Map<string, Device>();
  // Notices vary from 1 KB to 600 KB and one response is capped at 4 MiB.
  for (const group of batches(due, ({ size }) => Number(size), 1_500_000, 60)) {
    const notices = (await readings(group.map(({ number }) => number))).map(
      (data) => ({
        data,
        run: randomUUID(),
        matcher: prepareMatch(data.spec, data.recall),
      }),
    );
    if (!notices.length) continue;
    const hits = generation
      ? await identityHits(
          generation,
          notices.map(({ matcher }) => matcher),
        )
      : new Map<string, string[]>();
    const unread = [...new Set([...hits.values()].flat())].filter(
      (id) => !devices.has(id),
    );
    for (const ids of chunks(unread, 500)) {
      const page = await rows<{ object_id: string; data: Device | string }>(
        `SELECT object_id,data FROM device_index WHERE generation=? AND object_id IN (${marks(ids.length)})`,
        generation,
        ...ids,
      );
      for (const { object_id, data } of page)
        devices.set(object_id, unpack(data));
    }
    const results = notices.flatMap(({ data, run, matcher }) => {
      const candidates = new Set(
        selectors(matcher).flatMap(
          (entry) => hits.get(selectorKey(...entry)) ?? [],
        ),
      );
      return [...candidates].flatMap((id) => {
        const device = devices.get(id);
        const match = device && matcher.match(device);
        return match
          ? [
              [
                data.number,
                run,
                match.device.id,
                match.tier,
                JSON.stringify(match),
                matchProof(match, data.revision),
              ],
            ]
          : [];
      });
    });
    await writeRows(
      "INSERT INTO match_result (number,run_id,object_id,tier,data,proof)",
      results,
    );
    // Readers follow match_run, so the new run is published after its results.
    await writeRows(
      "INSERT INTO match_run (number,run_id,revision,generation,matched_at,parser_version)",
      notices.map(({ data, run }) => [
        data.number,
        run,
        data.revision,
        generation,
        stamp(),
        parserVersion,
      ]),
      "ON DUPLICATE KEY UPDATE run_id=VALUES(run_id),revision=VALUES(revision),generation=VALUES(generation),matched_at=VALUES(matched_at),parser_version=VALUES(parser_version)",
    );
    const replaced = group.filter(({ run_id }) => run_id);
    if (replaced.length) {
      // Keep one prior run for readers that captured it before the swap.
      const keep = [
        ...notices.map(({ run }) => run),
        ...replaced.map(({ run_id }) => run_id),
      ];
      await write(
        `DELETE FROM match_result WHERE number IN (${marks(replaced.length)}) AND run_id NOT IN (${marks(keep.length)})`,
        ...replaced.map(({ number }) => number),
        ...keep,
      );
    }
  }
  return due.length;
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
