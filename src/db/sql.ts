import { getAppContext } from "@forge/api";
import { kvs } from "@forge/kvs";
import sql, { migrationRunner, type UpdateQueryResponse } from "@forge/sql";
import { schema } from "./migrations/001";

// Forge bills every SQL request, so jobs report how many they used.
let requests = 0;
export const sqlRequests = () => requests;

const migrations = [
  ...Object.entries(schema).map(([table, ddl]) => ["001_" + table, ddl]),
  [
    "002_match_parser_version",
    "ALTER TABLE match_run ADD COLUMN parser_version INT NOT NULL DEFAULT 1",
  ],
] as [string, string][];

async function runMigrations() {
  // The runner spends two SQL requests to find that nothing is pending. Every
  // cold start would pay that, so the applied schema is remembered per install.
  const applied = getAppContext().installationAri + ":" + migrations.at(-1)![0];
  const key = "schema-applied";
  if ((await kvs.get<string>(key).catch(() => undefined)) === applied) return;
  await migrations
    .reduce((runner, [name, ddl]) => runner.enqueue(name, ddl), migrationRunner)
    .run();
  await kvs.set(key, applied).catch(() => undefined);
}

let ready: Promise<unknown> | undefined;
export function migrate() {
  ready ??= runMigrations().catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

export async function rows<T>(
  statement: string,
  ...values: unknown[]
): Promise<T[]> {
  requests++;
  const result = await sql
    .prepare<T>(statement)
    .bindParams(...values)
    .execute();
  if (!Array.isArray(result.rows)) throw new Error("Expected SQL result rows");
  return result.rows;
}

export async function write(statement: string, ...values: unknown[]) {
  requests++;
  const result = await sql
    .prepare<UpdateQueryResponse>(statement)
    .bindParams(...values)
    .execute();
  return result.rows;
}

export const unpack = <T>(value: T | string): T =>
  typeof value === "string" ? (JSON.parse(value) as T) : value;
export const stamp = () => new Date().toISOString();
export const marks = (length: number) =>
  Array.from({ length }, () => "?").join(",");
/** Forge SQL refuses a bound LIMIT, so page sizes are inlined as checked integers. */
export const limited = (size: number) => {
  if (!Number.isInteger(size) || size < 1 || size > 1000)
    throw new RangeError("Invalid page size");
  return "LIMIT " + size;
};
export const chunks = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );

/** Groups rows so one statement stays below the 1 MiB request limit. */
export function batches<T>(
  list: T[],
  size: (item: T) => number,
  bytes: number,
  count: number,
) {
  const groups: T[][] = [];
  let used = 0;
  for (const item of list) {
    const next = size(item);
    const group = groups.at(-1);
    if (group && used + next <= bytes && group.length < count) {
      group.push(item);
      used += next;
    } else {
      groups.push([item]);
      used = next;
    }
  }
  return groups;
}

/** Inserts many rows with as few requests as their size allows. */
export async function writeRows(
  insert: string,
  records: unknown[][],
  suffix = "",
) {
  const groups = batches(
    records,
    (record) => Buffer.byteLength(JSON.stringify(record)),
    700_000,
    200,
  );
  for (const group of groups)
    await write(
      insert +
        " VALUES " +
        group.map((record) => "(" + marks(record.length) + ")").join(",") +
        " " +
        suffix,
      ...group.flat(),
    );
}

/** Reads several settings with one request. Missing names are undefined. */
export async function settings(...names: string[]) {
  const found = await rows<{ name: string; value_json: unknown }>(
    "SELECT name,value_json FROM settings WHERE name IN (" +
      marks(names.length) +
      ")",
    ...names,
  );
  const values = new Map(
    found.map((row) => [row.name, unpack<unknown>(row.value_json as string)]),
  );
  return <T>(name: string) => values.get(name) as T | undefined;
}

export async function setting<T>(name: string): Promise<T | undefined> {
  const [row] = await rows<{ value_json: T | string }>(
    "SELECT value_json FROM settings WHERE name=?",
    name,
  );
  return row ? unpack(row.value_json) : undefined;
}
export async function saveSetting(name: string, value: unknown) {
  await write(
    "INSERT INTO settings (name,value_json) VALUES (?,?) ON DUPLICATE KEY UPDATE value_json=VALUES(value_json)",
    name,
    JSON.stringify(value),
  );
}
