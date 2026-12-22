import { beforeEach, describe, expect, it, vi } from "vitest";
import raw from "../static/app/preview-data.json";
import { fdaClient, readRecall } from "../src/services/fda/client";
import {
  assetsClient,
  findWorkspace,
  getValue,
  quoteAql,
} from "../src/services/assets/client";

const { jira } = vi.hoisted(() => ({ jira: vi.fn() }));
vi.mock("../src/services/atlassian", () => ({ jira }));

describe("openFDA device enforcement contract", () => {
  it("normalizes a recorded notice and uses a quoted recall number", async () => {
    const sample = raw[0]!;
    const fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        meta: { results: { total: 1 } },
        results: [sample],
      }),
    }));
    const client = fdaClient(fetch, "test-key");
    const found = await client.lookup(sample.recall_number.toLowerCase());
    expect(found?.recall).toMatchObject({
      number: "Z-0583-2027",
      classification: "Class II",
    });
    const [url] = fetch.mock.calls[0] as unknown as [string];
    const query = new URL(url).searchParams;
    expect(query.get("search")).toBe('recall_number:"Z-0583-2027"');
    expect(query.get("api_key")).toBe("test-key");
    expect(found?.recall.reportDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(readRecall({ ...sample, openfda: undefined })).toEqual(
      found?.recall,
    );
  });
  it("represents no results and rate limiting separately", async () => {
    const client = (status: number) =>
      fdaClient(async () => ({ ok: false, status, json: async () => ({}) }));
    await expect(client(404).lookup("Z-0001-2027")).resolves.toBeUndefined();
    await expect(client(429).lookup("Z-0001-2027")).rejects.toMatchObject({
      code: "rate-limit",
    });
  });
});

describe("Assets REST boundaries", () => {
  beforeEach(() => jira.mockReset());
  const workspaceId = "f1668d0c-828c-470c-b7d1-8c4f48cd345a";

  it("reads workspace list and paginates modern AQL results", async () => {
    jira.mockImplementationOnce(async (_, schema) =>
      schema.parse({ values: [{ workspaceId }] }),
    );
    expect(await findWorkspace()).toBe(workspaceId);
    const entry = {
      id: 88,
      objectKey: "SEQ-88",
      label: "ICU",
      attributes: [
        {
          objectTypeAttributeId: 22,
          objectAttributeValues: [{ referencedObject: { id: 45 } }],
        },
      ],
    };
    jira.mockImplementationOnce(async (_, schema) =>
      schema.parse({ values: [entry], isLast: false }),
    );
    jira.mockImplementationOnce(async (_, schema) =>
      schema.parse({ values: [{ ...entry, id: 89 }], isLast: true }),
    );
    const found = [];
    for await (const page of assetsClient(workspaceId).query(
      "objectTypeId = 5",
    ))
      found.push(...page);
    expect(found.map(({ id }) => id)).toEqual(["88", "89"]);
    expect(getValue(found[0]!, "22")).toBe("45");
    expect(jira.mock.calls[2]?.[0]).toContain("startAt=1&maxResults=100");
    expect(quoteAql('a"b')).toBe('"a\\"b"');
  });

  it("reads every page when Assets says hasMoreResults is false too early", async () => {
    const entry = { objectKey: "SEQ-1", label: "Pump", attributes: [] };
    const page = (first: number, length: number, isLast: boolean) => ({
      values: Array.from({ length }, (_, index) => ({
        ...entry,
        id: first + index,
      })),
      total: 375,
      isLast,
      hasMoreResults: false,
    });
    const read = async () => {
      const found = [];
      for await (const objects of assetsClient(workspaceId).query("Name = x"))
        found.push(...objects);
      return found;
    };
    const answer = (body: unknown) =>
      jira.mockImplementationOnce(async (_, schema) => schema.parse(body));
    for (const first of [0, 100, 200]) answer(page(first, 100, false));
    answer(page(300, 75, true));
    expect(await read()).toHaveLength(375);
    answer(page(0, 100, false));
    answer(page(100, 0, false));
    await expect(read()).rejects.toMatchObject({ code: "upstream" });
  });

  it("refuses malformed workspace or object identifiers", () => {
    expect(() => assetsClient("../workspace")).toThrow();
    expect(() => assetsClient(workspaceId).object("88?")).toThrow();
  });
});
