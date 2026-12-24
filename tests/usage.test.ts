import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import raw from "../static/app/preview-data.json";
import { schema } from "../src/db/migrations/001";
import type { Device } from "../src/shared/domain";
import { readRecall } from "../src/services/fda/client";
import { parseRecall } from "../src/services/parser/parse";
import { prepareMatch } from "../src/services/matcher/match";

type Statement = {
  all(...values: unknown[]): unknown[];
  run(...values: unknown[]): unknown;
};
type Database = { prepare(sql: string): Statement; exec(sql: string): void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => Database;
};

const fake = vi.hoisted(() => ({
  db: undefined as unknown,
  statements: [] as string[],
  devices: [] as Device[],
  applied: new Map<string, unknown>(),
  ddl: vi.fn(),
}));
const db = () => fake.db as Database;

// The statements run on a real SQL engine, with MySQL's upsert spelled its way.
vi.mock("@forge/sql", () => {
  const runner = {
    enqueue: () => runner,
    run: async () => fake.ddl(),
  };
  return {
    migrationRunner: runner,
    default: {
      prepare: (sql: string) => ({
        bindParams: (...values: unknown[]) => ({
          execute: async () => {
            fake.statements.push(sql);
            const statement = db().prepare(
              sql
                .replace(/ON DUPLICATE KEY UPDATE[\s\S]*$/, "")
                .replace(/^INSERT INTO/, "INSERT OR REPLACE INTO"),
            );
            if (/^\s*SELECT/.test(sql))
              return { rows: statement.all(...values) };
            statement.run(...values);
            return { rows: {} };
          },
        }),
      }),
    },
  };
});
vi.mock("@forge/api", () => ({
  default: {},
  getAppContext: () => ({ installationAri: "installation" }),
}));
vi.mock("@forge/kvs", () => ({
  kvs: {
    get: async (key: string) => fake.applied.get(key),
    set: async (key: string, value: unknown) => fake.applied.set(key, value),
  },
}));
const attributes = vi.hoisted(
  () => new Proxy({}, { get: (_, name) => String(name) }),
);
vi.mock("../src/services/assets/schema", () => ({
  statuses: ["In service", "Sequestered", "Retired"],
  requireAssets: async () => ({
    config: {
      types: Object.fromEntries(
        ["Device", "Device Model", "Manufacturer", "Department"].map((id) => [
          id,
          { id, attributes },
        ]),
      ),
    },
    client: {
      async *query(aql: string) {
        const object = (id: string, values: Record<string, string>) => ({
          id,
          label: id,
          updated: new Date().toISOString(),
          values,
        });
        if (aql.includes("= Device Model "))
          yield fake.devices.map((device) =>
            object("model-" + device.id, {
              "Model number": device.model,
              "UDI-DI": device.di,
              Manufacturer: device.manufacturer,
            }),
          );
        else if (aql.includes("= Manufacturer "))
          yield fake.devices.map((device) => object(device.manufacturer, {}));
        else if (aql.includes("= Device "))
          yield fake.devices.map((device) =>
            object(device.id, {
              "Asset tag": device.assetTag,
              Serial: device.serial,
              Lot: device.lot,
              Model: "model-" + device.id,
              "Recall status": device.status,
            }),
          );
        else yield [];
      },
    },
  }),
}));
vi.mock("../src/services/assets/client", () => ({
  getValue: (item: { values: Record<string, string> }, field: string) =>
    item.values[field] ?? "",
}));

import { migrate, rows, saveSetting } from "../src/db/sql";
import { syncDevices } from "../src/services/assets/inventory";
import { cacheRecalls } from "../src/services/fda/store";
import {
  dueNotices,
  listMatches,
  matchNotices,
} from "../src/services/matcher/repository";

const notices = (raw as unknown[]).map((entry) => ({
  raw: entry,
  recall: readRecall(entry),
}));
const numbers = notices.map(({ recall }) => recall.number);
const used = async (work: () => Promise<unknown>) => {
  const before = fake.statements.length;
  await work();
  return fake.statements.length - before;
};
const device = (id: string, change: Partial<Device>): Device => ({
  id,
  assetTag: "EQ-" + id,
  model: "",
  serial: "S" + id,
  lot: "",
  mfgDate: "",
  di: "",
  packagingDIs: [],
  manufacturer: "Unrelated",
  manufacturerAliases: [],
  family: "",
  departmentId: "unassigned",
  department: "Unassigned",
  assignee: "",
  location: "",
  status: "In service",
  activeRecalls: [],
  updatedAt: "",
  ...change,
});

beforeEach(() => {
  fake.db = new DatabaseSync(":memory:");
  for (const ddl of Object.values(schema))
    db().exec(ddl.replace(/,\s*INDEX \w+ \([^)]*\)/g, ""));
  db().exec("ALTER TABLE match_run ADD COLUMN parser_version INT DEFAULT 1");
  fake.statements.length = 0;
  // Two devices for every notice: one that its identifiers reach, one that they do not.
  fake.devices = notices.flatMap(({ recall }, index) => {
    const spec = parseRecall(recall);
    return [
      device("1" + String(index).padStart(3, "0"), {
        model: spec.models[0] ?? "",
        di: spec.udiDIs[0]?.gtin ?? "",
        manufacturer: recall.firm,
      }),
      device("2" + String(index).padStart(3, "0"), {
        model: "NONE" + index,
      }),
    ];
  });
});

describe("Forge SQL usage", () => {
  it("checks the applied schema without SQL after the first start", async () => {
    await migrate();
    expect(fake.ddl).toHaveBeenCalledTimes(1);
    vi.resetModules();
    const restarted = await import("../src/db/sql");
    await restarted.migrate();
    expect(fake.ddl).toHaveBeenCalledTimes(1);
  });

  it("gives grouped notices the results that each notice gives alone", async () => {
    await cacheRecalls(notices);
    await syncDevices();
    await matchNotices(numbers);
    const stored = await rows<{ data: string }>(
      "SELECT data FROM device_index",
    );
    const register = stored.map(({ data }) => JSON.parse(data) as Device);
    let total = 0;
    for (const { recall } of notices) {
      const matcher = prepareMatch(parseRecall(recall), recall);
      const expected = register
        .flatMap((entry) => matcher.match(entry) ?? [])
        .map(({ device, tier, evidence }) => [device.id, tier, evidence])
        .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
      const found = await listMatches(recall.number);
      expect(
        found.map(({ device, tier, evidence }) => [device.id, tier, evidence]),
      ).toEqual(expected);
      total += expected.length;
    }
    expect(total).toBeGreaterThan(0);
  });

  it("spends almost nothing when FDA and Assets have not changed", async () => {
    await cacheRecalls(notices);
    const first = await syncDevices();
    await matchNotices(numbers);
    expect(await used(() => cacheRecalls(notices))).toBe(1);
    expect(await used(() => matchNotices(numbers))).toBe(2);
    expect(await used(syncDevices)).toBe(3);
    expect((await syncDevices()).generation).toBe(first.generation);
    expect(await dueNotices("", "1900-01-01", 120)).toEqual([]);
  });

  it("matches a whole register again with a handful of requests", async () => {
    await cacheRecalls(notices);
    const first = await syncDevices();
    await matchNotices(numbers);
    fake.devices[0]!.lot = "CHANGED";
    expect((await syncDevices()).generation).not.toBe(first.generation);
    expect(await dueNotices("", "1900-01-01", 120)).toHaveLength(
      numbers.length,
    );
    expect(await used(() => matchNotices(numbers))).toBeLessThanOrEqual(8);
  });

  it("rebuilds the index when a hold it recorded was undone in Assets", async () => {
    const first = await syncDevices();
    const id = fake.devices[0]!.id;
    const [row] = await rows<{ data: string }>(
      "SELECT data FROM device_index WHERE object_id=?",
      id,
    );
    db()
      .prepare("UPDATE device_index SET data=? WHERE object_id=?")
      .run(
        JSON.stringify({ ...JSON.parse(row!.data), status: "Sequestered" }),
        id,
      );
    expect((await syncDevices()).generation).not.toBe(first.generation);
  });

  it("matches again after a parser change recorded in the inventory", async () => {
    const first = await syncDevices();
    await saveSetting("inventory", { ...first, parser: 0 });
    expect((await syncDevices()).generation).not.toBe(first.generation);
  });
});
