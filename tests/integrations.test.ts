import { beforeEach, describe, expect, it, vi } from "vitest";
import raw from "../static/app/preview-data.json";
import { campaignIssues, completeIssue } from "../src/services/campaign/jira";
import { fdaDocument } from "../src/services/graph/sync";
import { readRecall } from "../src/services/fda/client";
import type { Device } from "../src/shared/domain";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/services/atlassian", () => ({ jira: call }));
vi.mock("../src/services/audit/ledger", () => ({
  audited: async ({
    reconcile,
    apply,
  }: {
    reconcile: () => Promise<unknown>;
    apply: () => Promise<unknown>;
  }) => (await reconcile()) ?? (await apply()),
}));
vi.mock("@forge/teamwork-graph", () => ({ default: {} }));
vi.mock("../src/db/sql", () => ({
  rows: vi.fn(),
  stamp: vi.fn(),
  unpack: vi.fn(),
  write: vi.fn(),
}));

describe("Jira issue and Graph object contracts", () => {
  const recall = readRecall(raw[0]);
  beforeEach(() => call.mockReset());
  const next = (data: unknown) =>
    call.mockImplementationOnce(async (_, schema) => schema.parse(data));
  it("creates a parent and a department subtask with ADF and the configured assignee", async () => {
    next({
      issueTypes: [
        { id: "10005", subtask: false, hierarchyLevel: 0 },
        { id: "10006", subtask: true },
      ],
    });
    next({ issues: [] });
    next({ key: "BIO-1" });
    next({ issues: [] });
    next({ key: "BIO-2" });

    const issues = await campaignIssues("BIO", recall, "reviewer");
    expect(await issues.parent()).toBe("BIO-1");
    const device = {
      assetTag: "LT-987",
      serial: "2038",
      location: "Bay 1",
      assignee: "reviewer",
    } as Device;
    expect(await issues.department("BIO-1", "12", "ICU", [device])).toBe(
      "BIO-2",
    );
    expect(call.mock.calls.at(-1)?.[2]?.body.fields).toMatchObject({
      project: { key: "BIO" },
      parent: { key: "BIO-1" },
      assignee: { accountId: "reviewer" },
      labels: ["sequester-z-0583-2027-12"],
      description: {
        type: "doc",
        version: 1,
        content: [
          expect.objectContaining({ type: "paragraph" }),
          expect.objectContaining({ type: "table" }),
        ],
      },
    });
  });

  it("chooses a Done transition and reconciles an already closed work item", async () => {
    next({ fields: { status: { statusCategory: { key: "indeterminate" } } } });
    next({
      transitions: [{ id: "21", to: { statusCategory: { key: "done" } } }],
    });
    next(undefined);
    await completeIssue("BIO-2", "reviewer");
    expect(call.mock.calls.at(-1)?.[2]?.body).toEqual({
      transition: { id: "21" },
    });
    call.mockClear();
    next({ fields: { status: { statusCategory: { key: "done" } } } });
    await completeIssue("BIO-2", "reviewer");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("maps only FDA notice data to stable workspace-wide documents", () => {
    const changed = "2026-12-21T12:00:00.000Z";
    const document = fdaDocument(recall, changed);
    expect(document).toMatchObject({
      id: recall.number,
      updateSequenceNumber: Date.parse(changed),
      permissions: {
        accessControls: [{ principals: [{ type: "ATLASSIAN_WORKSPACE" }] }],
      },
    });
    expect(document["atlassian:document"].content.text).toContain(recall.code);
    expect(document["atlassian:document"].content.text).toContain(
      recall.reason,
    );
    expect(new URL(document.url).hostname).toBe("api.fda.gov");
  });
});
