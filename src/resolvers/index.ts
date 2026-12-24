import { randomUUID } from "node:crypto";
import Resolver from "@forge/resolver";
import { kvs } from "@forge/kvs";
import { z } from "zod";
import { enqueue, type Job } from "../consumers/jobs";
import { type JobStatus } from "../consumers/handler";
import { migrate, rows, saveSetting, setting, settings } from "../db/sql";
import { describe, DomainError, fromError, ok } from "../shared/errors";
import {
  campaignOpen,
  classification,
  identifier,
  issueKey,
  itemUpdate,
  objectId,
  projectKey,
  review,
} from "../shared/input";
import {
  type InventoryPointer,
  inventoryPage,
} from "../services/assets/inventory";
import {
  type AssetsConfig,
  bootstrap,
  hasAssetsAccess,
} from "../services/assets/schema";
import { requirePermissions } from "../services/atlassian";
import { checkProject } from "../services/campaign/jira";
import {
  campaign,
  campaignForIssue,
  deviceStatus,
  setup,
  updateCampaignItem,
} from "../services/campaign/service";
import { campaignCSV, closeGate } from "../services/campaign/state";
import { recallNumber } from "../services/fda/client";
import {
  cacheRecall,
  liveFDA,
  reading,
  recallFeed,
} from "../services/fda/store";
import {
  decide,
  listMatches,
  matchSummary,
} from "../services/matcher/repository";
import { readingPreview } from "./reading-preview";
import { actor, admin, type Context, contextShape, team } from "./access";

const resolver = new Resolver();
const empty = z.object({}).default({});
const byNumber = z.object({ number: recallNumber });
const after = objectId.or(z.literal("")).default("");
const portalModule = "sequester-portal";

function define<T>(
  name: string,
  validation: z.ZodType<T>,
  execute: (input: T, context: Context) => Promise<unknown>,
) {
  resolver.define(name, async ({ payload, context }) => {
    const requestId = randomUUID();
    try {
      const input = validation.parse(payload);
      await migrate();
      return ok(await execute(input, contextShape.parse(context)));
    } catch (error) {
      const result =
        error instanceof z.ZodError
          ? {
              ok: false,
              code: "input",
              message: "Check the format of the information you entered.",
            }
          : fromError(error);
      if (result.code === "internal")
        console.error(
          JSON.stringify({
            requestId,
            operation: name,
            kind: describe(error),
          }),
        );
      return { ...result, requestId };
    }
  });
}

async function start(job: Job) {
  const id = await enqueue(job);
  return { jobId: id.jobId };
}

define(
  "feed",
  z.object({
    classification: classification.optional(),
    exposure: z.boolean().optional(),
    coverage: z.enum(["full", "partial", "unparsed"]).optional(),
    status: z.string().max(32).optional(),
    before: z.string().max(40).optional(),
  }),
  async (input, ctx) => {
    await team(ctx);
    const records = await recallFeed(input);
    const last = records.at(-1);
    const saved = await settings("poll-last", "job:poll", "inventory");
    return {
      records,
      next:
        records.length === 30 && last
          ? last.reportDate + "/" + last.number
          : "",
      poll: saved("poll-last"),
      job: saved("job:poll"),
      inventory: saved("inventory"),
    };
  },
);
define("lookup", byNumber, async ({ number }, ctx) => {
  await team(ctx);
  const client = await liveFDA();
  const found = await client.lookup(number);
  if (!found)
    throw new DomainError(
      "missing",
      "openFDA has no record for " + number + ". Check the recall number.",
    );
  await cacheRecall(found.recall, found.raw);
  await reading(number);
  await start({ type: "match", number });
  return { number };
});
define("recall", byNumber, async ({ number }, ctx) => {
  await team(ctx);
  const { recall, spec } = await reading(number);
  const jobs = ["match", "open", "close"].map(
    (type) => "job:" + type + ":" + number,
  );
  const [summary, saved] = await Promise.all([
    matchSummary(number),
    settings(...jobs),
  ]);
  const [matchJob, opening, closing] = jobs.map((name) =>
    saved<JobStatus>(name),
  );
  if (!summary.current && (!matchJob || matchJob.phase === "done")) {
    // Older recalls can fall outside the next automatic FDA polling window.
    const key = "job:match:" + number;
    await saveSetting(key, {
      phase: "working",
      at: new Date().toISOString(),
      message: "",
    });
    try {
      await start({ type: "match", number });
    } catch (error) {
      const failure = fromError(error);
      await saveSetting(key, {
        phase: "error",
        at: new Date().toISOString(),
        message: failure.message,
      });
    }
  }
  return {
    ...readingPreview(recall, spec),
    summary,
    matchJob,
    campaign: await campaign(number),
    opening,
    closing,
  };
});
define(
  "matches",
  byNumber.extend({ after }),
  async ({ number, after }, ctx) => {
    await team(ctx);
    const records = await listMatches(number, { after });
    return {
      records,
      next: records.length === 100 ? records.at(-1)!.device.id : "",
    };
  },
);
define("decide", review, async ({ number, id, decision }, ctx) => {
  await decide(number, id, decision, await team(ctx, true));
  return true;
});
define("inventory", z.object({ after }), async ({ after }, ctx) => {
  await team(ctx);
  return {
    ...(await inventoryPage(after, 60)),
    job: await setting<JobStatus>("job:sync"),
  };
});
define("sync", empty, async (_, ctx) => {
  await admin(ctx);
  return start({ type: "sync" });
});

define("open", campaignOpen, async ({ number, includeProbable }, ctx) => {
  const user = await team(ctx, true);
  const { project } = await setup();
  if (!project)
    throw new DomainError("missing", "Choose a JSM project in setup first.");
  await requirePermissions(["CREATE_ISSUES"], project);
  return start({ type: "open", number, actor: user, includeProbable });
});
define("close", byNumber, async ({ number }, ctx) => {
  const user = await team(ctx, true);
  const current = await campaign(number);
  if (
    !current ||
    (current.state !== "closing" && !closeGate(current).allowed)
  ) {
    throw new DomainError(
      "conflict",
      "Complete and verify every device checklist before closing.",
    );
  }
  return start({ type: "close", number, actor: user });
});
define("issueCampaign", empty, async (_, ctx) => {
  await team(ctx);
  const issue = issueKey.safeParse(ctx.extension?.issue?.key);
  return issue.success ? campaignForIssue(issue.data) : null;
});
define(
  "item",
  byNumber.extend({ id: objectId, update: itemUpdate }),
  async ({ number, id, update }, ctx) => {
    const user = await team(ctx, true);
    const key =
      ctx.moduleKey === "sequester-issue"
        ? issueKey.parse(ctx.extension?.issue?.key)
        : undefined;
    await updateCampaignItem(number, id, update, user, key);
    return true;
  },
);
define("csv", byNumber, async ({ number }, ctx) => {
  await team(ctx);
  const current = await campaign(number);
  if (!current)
    throw new DomainError("missing", "No campaign exists for this recall.");
  return campaignCSV(current);
});
define("portalConfig", empty, async (_, ctx) => {
  actor(ctx);
  if (ctx.moduleKey !== portalModule)
    throw new DomainError(
      "permission",
      "Use the equipment check within the request portal.",
    );
  const config = await setup();
  return {
    enabled:
      !!config.portalRequestType &&
      config.portalRequestType === ctx.extension?.request?.typeId,
  };
});
define(
  "deviceStatus",
  z.object({ assetTag: identifier }),
  async ({ assetTag }, ctx) => {
    if (ctx.moduleKey === portalModule) {
      actor(ctx);
      const config = await setup();
      if (
        !config.portalRequestType ||
        ctx.extension?.request?.typeId !== config.portalRequestType
      ) {
        throw new DomainError(
          "permission",
          "This request type does not have an equipment check.",
        );
      }
    } else await team(ctx);
    return deviceStatus(assetTag);
  },
);

define("admin", empty, async (_, ctx) => {
  await admin(ctx);
  const types = ["poll", "sync", "seed", "reset"];
  const saved = await settings(
    "assets",
    "inventory",
    "poll-last",
    ...types.map((type) => "job:" + type),
  );
  const assets = saved<AssetsConfig>("assets");
  return {
    config: await setup(),
    assets,
    assetsAccess: assets ? await hasAssetsAccess(assets) : false,
    inventory: saved<InventoryPointer>("inventory"),
    poll: saved("poll-last"),
    hasKey: !!(
      (await kvs.getSecret("openfda-key")) || process.env.OPENFDA_API_KEY
    ),
    graph: await rows(
      "SELECT active,last_run_at,objects_sent,error FROM graph_sync WHERE active=TRUE",
    ),
    audit: await rows(
      "SELECT at,action,actor,target,status FROM audit ORDER BY at DESC LIMIT 35",
    ),
    jobs: Object.fromEntries(
      types.map((type) => [type, saved<JobStatus>("job:" + type)]),
    ),
  };
});
define(
  "settings",
  z.object({
    project: projectKey,
    pollHours: z.number().int().min(1).max(24),
    apiKey: z.string().trim().max(200).optional(),
    departmentAssignees: z
      .record(z.string().regex(/^\d{1,32}$/), z.string().trim().min(1).max(128))
      .default({}),
    portalRequestType: z.number().int().positive().optional(),
  }),
  async ({ apiKey, ...config }, ctx) => {
    await admin(ctx);
    await checkProject(config.project);
    if (apiKey) await kvs.setSecret("openfda-key", apiKey);
    await saveSetting("setup", config);
    return true;
  },
);
define("createSchema", empty, async (_, ctx) => {
  const id = await admin(ctx);
  // Resolvers stop at 25 seconds, so leave room for the call in flight.
  return { done: await bootstrap(id, Date.now() + 14_000) };
});
define(
  "adminJob",
  z.object({ type: z.enum(["seed", "reset", "poll"]) }),
  async ({ type }, ctx) => {
    const id = await admin(ctx);
    return start(type === "poll" ? { type, force: true } : { type, actor: id });
  },
);

export const handler = resolver.getDefinitions();
