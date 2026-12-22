import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ status: vi.fn(), permit: vi.fn() }));
vi.mock("../src/db/sql", () => ({ migrate: vi.fn() }));
vi.mock("../src/consumers/jobs", () => ({ enqueue: vi.fn() }));
vi.mock("../src/services/atlassian", () => ({
  requirePermissions: fake.permit,
}));
vi.mock("../src/services/assets/inventory", () => ({ findDevice: vi.fn() }));
vi.mock("../src/services/campaign/service", () => ({
  deviceStatus: fake.status,
  setup: async () => ({ project: "BIOMED" }),
}));
vi.mock("../src/services/fda/store", () => ({ recallFeed: vi.fn() }));
vi.mock("../src/services/matcher/repository", () => ({ listMatches: vi.fn() }));

const { check } = await import("../src/agent/actions");
beforeEach(() => vi.clearAllMocks());

it("reads the agent's user from the platform principal", async () => {
  fake.status.mockResolvedValue({ state: "hold", recalls: [] });
  await expect(
    check(
      { assetTagOrSerial: "EQ-0011" },
      { principal: { accountId: "user-1" } },
    ),
  ).resolves.toMatchObject({ state: "hold" });
  expect(fake.permit).toHaveBeenCalledWith(["BROWSE_PROJECTS"], "BIOMED");
});

it("ignores a user named in the agent payload", async () => {
  await expect(
    check(
      {
        assetTagOrSerial: "EQ-0011",
        context: { principal: { accountId: "someone-else" } },
      },
      {},
    ),
  ).resolves.toMatchObject({ code: "permission" });
  expect(fake.status).not.toHaveBeenCalled();
});
