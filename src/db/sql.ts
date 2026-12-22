import sql, { migrationRunner, type UpdateQueryResponse } from "@forge/sql";
import { schema } from "./migrations/001";

let ready: Promise<unknown> | undefined;
export function migrate() {
  ready ??= Object.entries(schema)
    .reduce(
      (runner, [table, ddl]) => runner.enqueue("001_" + table, ddl),
      migrationRunner,
    )
    .enqueue(
      "002_match_parser_version",
      "ALTER TABLE match_run ADD COLUMN parser_version INT NOT NULL DEFAULT 1",
    )
    .run()
    .catch((error: unknown) => {
      ready = undefined;
      throw error;
    });
  return ready;
}

export async function rows<T>(
  statement: string,
  ...values: unknown[]
): Promise<T[]> {
  const result = await sql
    .prepare<T>(statement)
    .bindParams(...values)
    .execute();
  if (!Array.isArray(result.rows)) throw new Error("Expected SQL result rows");
  return result.rows;
}

export async function write(statement: string, ...values: unknown[]) {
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
