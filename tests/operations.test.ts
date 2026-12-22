import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AsyncEvent } from "@forge/events";
import type { Job } from "../src/consumers/jobs";

const fake = vi.hoisted(() => ({
  state: new Map<string, unknown>(),
  sync: vi.fn(),
  seed: vi.fn(),
  reset: vi.fn(),
  match: vi.fn(),
  prepare: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  graph: vi.fn(),
  cache: vi.fn(),
  enqueue: vi.fn(),
  published: vi.fn(),
  page: vi.fn(),
  audit: new Map<
    string,
    { at: string; status: string; result_json?: string }
  >(),
}));
vi.mock("../src/db/sql", async (importOriginal) => ({
  chunks: (await importOriginal<typeof import("../src/db/sql")>()).chunks,
  migrate: async () => undefined,
  setting: async (key: string) => fake.state.get(key),
  saveSetting: async (key: string, value: unknown) => {
    fake.state.set(key, value);
  },
  stamp: () => new Date().toISOString(),
  unpack: (value: string) => JSON.parse(value),
  rows: async (statement: string, id: string) => {
    if (statement.includes("FROM audit"))
      return [...(fake.audit.has(id) ? [fake.audit.get(id)] : [])];
    return [];
  },
  write: async (statement: string, ...values: string[]) => {
    if (statement.includes("INSERT INTO audit"))
      fake.audit.set(values[0]!, { at: values[1]!, status: "pending" });
    else if (statement.includes("UPDATE audit")) {
      const row = fake.audit.get(values[1]!)!;
      fake.audit.set(values[1]!, {
        ...row,
        status: "done",
        result_json: values[0],
      });
    }
  },
}));
vi.mock("@forge/events", () => ({
  Queue: class {
    push = fake.enqueue;
  },
  InvocationError: class {},
  InvocationErrorCode: { FUNCTION_RETRY_REQUEST: "FUNCTION_RETRY_REQUEST" },
}));
vi.mock("@forge/realtime", () => ({ publishGlobal: fake.published }));
vi.mock("../src/services/assets/demo", () => ({
  seedDemo: fake.seed,
  resetDemo: fake.reset,
}));
vi.mock("../src/services/assets/inventory", () => ({ syncDevices: fake.sync }));
vi.mock("../src/services/campaign/service", () => ({
  prepareCampaign: fake.prepare,
  applyCampaign: fake.open,
  finishCampaign: fake.close,
  setup: async () => ({ pollHours: 1 }),
}));
vi.mock("../src/services/fda/store", () => ({
  cacheRecall: fake.cache,
  liveFDA: async () => ({ page: fake.page }),
}));
vi.mock("../src/services/graph/sync", () => ({ syncConnection: fake.graph }));
vi.mock("../src/services/matcher/repository", () => ({
  matchInventory: fake.match,
}));

import { handler } from "../src/consumers/handler";
import { audited } from "../src/services/audit/ledger";

describe("operation replay", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.state.clear();
    fake.audit.clear();
    fake.seed.mockResolvedValue(["Z-0020-2027"]);
    fake.page.mockResolvedValue({
      count: 1,
      total: 1,
      records: [{ recall: { number: "Z-0020-2027" }, raw: {} }],
    });
  });
  const number = "Z-0020-2027";
  const actor = "reviewer";
  const cases: [Job, typeof fake.sync][] = [
    [{ type: "poll", force: true }, fake.cache],
    [{ type: "sync" }, fake.sync],
    [{ type: "seed", actor }, fake.seed],
    [{ type: "reset", actor }, fake.reset],
    [{ type: "match", number }, fake.match],
    [{ type: "open", number, actor, includeProbable: false }, fake.open],
    [{ type: "close", number, actor }, fake.close],
    [{ type: "graph", id: "connection-id" }, fake.graph],
    [{ type: "rematch" }, fake.published],
  ];
  it.each(cases)(
    "acknowledges a successful redelivery once for %j",
    async (job, effect) => {
      const event = {
        body: job,
        queueName: "sequester-operations",
        jobId: "job",
        eventId: "event",
      } as AsyncEvent;
      await expect(handler(event)).resolves.toBe(true);
      await expect(handler(event)).resolves.toBe(true);
      expect(effect).toHaveBeenCalledTimes(1);
    },
  );

  it("recovers a create effect that completed before the audit could mark it done", async () => {
    let external: { key: string } | undefined;
    const apply = vi.fn(async () => {
      external = { key: "BIOMED-14" };
      throw new Error("Response interrupted");
    });
    const intent = {
      id: "operation",
      actor,
      action: "Create issue",
      target: "BIOMED",
      create: true,
      reconcile: async () => external,
      apply,
    };
    await expect(audited(intent)).rejects.toThrow("Response interrupted");
    expect(fake.audit.get(intent.id)?.status).toBe("pending");
    await expect(audited(intent)).resolves.toEqual({ key: "BIOMED-14" });
    await expect(audited(intent)).resolves.toEqual({ key: "BIOMED-14" });
    expect(fake.audit.get(intent.id)?.status).toBe("done");
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
