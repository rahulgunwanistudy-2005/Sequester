import { createHash } from "node:crypto";
import api from "@forge/api";
import { kvs } from "@forge/kvs";
import { marks, rows, stamp, unpack, writeRows } from "../../db/sql";
import type { CodeSpec, Coverage, Recall, Tier } from "../../shared/domain";
import { DomainError } from "../../shared/errors";
import { parseRecall, parserVersion } from "../parser/parse";
import { fdaClient, readRecall } from "./client";

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export async function liveFDA() {
  const key = await kvs.getSecret<string>("openfda-key");
  return fdaClient((url) => api.fetch(url), key ?? process.env.OPENFDA_API_KEY);
}

interface Cached {
  number: string;
  raw_json: unknown;
  revision: string;
  changed_at: string;
}

/** Saves new and changed notices. An unchanged notice costs no write. */
export async function cacheRecalls(
  records: { recall: Recall; raw: unknown }[],
) {
  if (!records.length) return;
  const known = new Map(
    (
      await rows<{ number: string; revision: string }>(
        "SELECT number,revision FROM recall WHERE number IN (" +
          marks(records.length) +
          ")",
        ...records.map(({ recall }) => recall.number),
      )
    ).map((row) => [row.number, row.revision]),
  );
  const now = stamp();
  const changed = records
    .map((record) => ({ ...record, revision: digest(record.recall) }))
    .filter(({ recall, revision }) => known.get(recall.number) !== revision);
  await writeRows(
    "INSERT INTO recall (number,event_id,classification,status,firm,product,code,more_code,reason,report_date,initiation_date,distribution,raw_json,revision,changed_at,fetched_at)",
    changed.map(({ recall, raw, revision }) => [
      recall.number,
      recall.eventId,
      recall.classification,
      recall.status,
      recall.firm,
      recall.product,
      recall.code,
      "", // raw_json holds the continuation. Two copies can exceed the request limit.
      recall.reason,
      recall.reportDate,
      recall.initiatedDate,
      recall.distribution,
      JSON.stringify(raw),
      revision,
      now,
      now,
    ]),
    `ON DUPLICATE KEY UPDATE changed_at=IF(revision<>VALUES(revision),VALUES(changed_at),changed_at),
     revision=VALUES(revision), event_id=VALUES(event_id), classification=VALUES(classification), status=VALUES(status),
     firm=VALUES(firm), product=VALUES(product), code=VALUES(code), more_code=VALUES(more_code), reason=VALUES(reason),
     report_date=VALUES(report_date), initiation_date=VALUES(initiation_date), distribution=VALUES(distribution),
     raw_json=VALUES(raw_json), fetched_at=VALUES(fetched_at)`,
  );
}
export const cacheRecall = (recall: Recall, raw: unknown) =>
  cacheRecalls([{ recall, raw }]);

const missing = () =>
  new DomainError(
    "missing",
    "This FDA recall is not in the local register. Look it up by recall number.",
  );

export async function cachedRecall(number: string) {
  const [row] = await rows<Cached>(
    "SELECT number,raw_json,revision,changed_at FROM recall WHERE number=?",
    number,
  );
  if (!row) throw missing();
  return { ...row, recall: readRecall(unpack(row.raw_json)) };
}

interface ParsedRow extends Cached {
  parsed_revision: string | null;
  parser_version: number | null;
  spec_json: CodeSpec | string | null;
}

/** Reads notices with their interpretation, parsing only what is out of date. */
export async function readings(numbers: string[]) {
  if (!numbers.length) return [];
  const found = await rows<ParsedRow>(
    `SELECT r.number,r.raw_json,r.revision,r.changed_at,
      p.revision AS parsed_revision,p.parser_version,p.spec_json
     FROM recall r LEFT JOIN recall_parse p ON p.number=r.number
     WHERE r.number IN (${marks(numbers.length)})`,
    ...numbers,
  );
  const parsed: unknown[][] = [];
  const results = found.map(
    ({ parsed_revision, parser_version, spec_json, ...row }) => {
      const cached = { ...row, recall: readRecall(unpack(row.raw_json)) };
      const current =
        parsed_revision === row.revision && parser_version === parserVersion;
      const saved =
        current && spec_json ? unpack<CodeSpec | null>(spec_json) : null;
      if (saved) return { ...cached, spec: saved };
      const spec = parseRecall(cached.recall);
      if (!current) {
        const serialized = JSON.stringify(spec);
        // Forge SQL caps a query at 1 MiB. Oversized specs are reconstructed from the public cache.
        const savedSpec =
          Buffer.byteLength(JSON.stringify(serialized)) <= 900_000
            ? serialized
            : "null";
        parsed.push([
          row.number,
          parserVersion,
          row.revision,
          savedSpec,
          spec.confidence,
          stamp(),
        ]);
      }
      return { ...cached, spec };
    },
  );
  await writeRows(
    "INSERT INTO recall_parse (number,parser_version,revision,spec_json,coverage,parsed_at)",
    parsed,
    "ON DUPLICATE KEY UPDATE parser_version=VALUES(parser_version),revision=VALUES(revision),spec_json=VALUES(spec_json),coverage=VALUES(coverage),parsed_at=VALUES(parsed_at)",
  );
  return results;
}

export async function reading(number: string) {
  const [found] = await readings([number]);
  if (!found) throw missing();
  return found;
}

interface FeedFilter {
  classification?: string;
  exposure?: boolean;
  coverage?: Coverage;
  status?: string;
  before?: string;
}
interface FeedRow {
  number: string;
  classification: Recall["classification"];
  firm: string;
  product: string;
  status: string;
  reportDate: string;
  coverage: Coverage | null;
  matched: boolean | number;
  exact: number;
  probable: number;
  possible: number;
}
export async function recallFeed(filters: FeedFilter) {
  const where: string[] = [];
  const parameters: unknown[] = [];
  const add = (field: string, value: unknown) => {
    if (value !== undefined) {
      where.push(field);
      parameters.push(value);
    }
  };
  add("r.classification=?", filters.classification);
  add("p.coverage=?", filters.coverage);
  add("r.status=?", filters.status);
  add("CONCAT(r.report_date,'/',r.number)<?", filters.before);
  const totals = "COALESCE(SUM(m.tier IN ('exact','probable','possible')),0)";
  const having =
    filters.exposure === true
      ? "HAVING " + totals + ">0"
      : filters.exposure === false
        ? "HAVING run.run_id IS NOT NULL AND " + totals + "=0"
        : "";
  const counts = (["exact", "probable", "possible"] satisfies Tier[])
    .map((tier) => "COALESCE(SUM(m.tier='" + tier + "'),0) AS " + tier)
    .join(",");
  return rows<FeedRow>(
    `SELECT r.number,r.classification,r.firm,LEFT(r.product,240) AS product,r.status,r.report_date AS reportDate,
      p.coverage,run.run_id IS NOT NULL AS matched,${counts}
     FROM recall r LEFT JOIN recall_parse p ON p.number=r.number AND p.revision=r.revision AND p.parser_version=?
     LEFT JOIN match_run run ON run.number=r.number AND run.revision=r.revision AND run.parser_version=?
     LEFT JOIN match_result m ON m.number=run.number AND m.run_id=run.run_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     GROUP BY r.number,r.classification,r.firm,LEFT(r.product,240),r.status,r.report_date,p.coverage,run.run_id
     ${having} ORDER BY r.report_date DESC,r.number DESC LIMIT 30`,
    parserVersion,
    parserVersion,
    ...parameters,
  );
}
