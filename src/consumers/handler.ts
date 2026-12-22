import {
  type AsyncEvent,
  InvocationError,
  InvocationErrorCode,
} from "@forge/events";
import { publishGlobal } from "@forge/realtime";
import { chunks, migrate, rows, saveSetting, setting, stamp } from "../db/sql";
import { describe, DomainError, fromError } from "../shared/errors";
import { seedDemo, resetDemo } from "../services/assets/demo";
import { syncDevices } from "../services/assets/inventory";
import {
  applyCampaign,
  finishCampaign,
  prepareCampaign,
  setup,
} from "../services/campaign/service";
import { daysAgo } from "../services/fda/client";
import { cacheRecall, liveFDA } from "../services/fda/store";
import { syncConnection } from "../services/graph/sync";
import { matchInventory } from "../services/matcher/repository";
import { enqueue, type Job, jobSchema } from "./jobs";

async function notify() {
  try {
    await publishGlobal("sequester-change", { refresh: true });
  } catch {
    /* A UI reload reads the durable state even when Realtime is unavailable. */
  }
}

export interface JobStatus {
  phase: "working" | "done" | "error";
  at: string;
  message: string;
  eventId?: string;
}
export const jobKey = (job: Job) =>
  "job:" + job.type + ("number" in job ? ":" + job.number : "");

async function allConnections() {
  const connections = await rows<{ connection_id: string }>(
    "SELECT connection_id FROM graph_sync WHERE active=TRUE",
  );
  for (const { connection_id } of connections)
    await enqueue({ type: "graph", id: connection_id });
}

// Notices share no rows, so a small group can run at the same time.
async function each<T>(items: T[], run: (item: T) => Promise<unknown>) {
  for (const group of chunks(items, 8)) await Promise.all(group.map(run));
}

async function poll(job: Extract<Job, { type: "poll" }>) {
  const cached = await setting<{ at: string }>("poll-last");
  if (
    !job.force &&
    !job.from &&
    cached &&
    Date.now() - Date.parse(cached.at) <
      (await setup()).pollHours * 3_600_000 - 60_000
  )
    return;
  const from = job.from ?? daysAgo(cached ? 14 : 90);
  const to = job.to ?? daysAgo(0);
  const skip = job.skip ?? 0;
  const fda = await liveFDA();
  const page = await fda.page(
    "report_date:[" + from + " TO " + to + "]",
    skip,
    100,
  );
  await each(page.records, async ({ recall, raw }) => {
    await cacheRecall(recall, raw);
    await matchInventory(recall.number);
  });
  if (skip + page.count < page.total && page.count > 0) {
    if (skip + page.count >= 25_000)
      throw new DomainError(
        "upstream",
        "FDA pagination limit reached. Narrow the polling window.",
      );
    await enqueue({ type: "poll", from, to, skip: skip + page.count });
    return "more";
  }
  await saveSetting("poll-last", { at: stamp(), through: to });
  await allConnections();
}

async function rematch(job: Extract<Job, { type: "rematch" }>) {
  const list = await rows<{ number: string }>(
    `SELECT r.number FROM recall r LEFT JOIN campaign c ON c.id=r.number
     WHERE r.number>? AND (r.report_date>=? OR c.state IN ('opening','open','closing'))
     ORDER BY r.number LIMIT 60`,
    job.before ?? "",
    daysAgo(90).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3"),
  );
  await each(list, ({ number }) => matchInventory(number));
  if (list.length === 60) {
    await enqueue({ type: "rematch", before: list.at(-1)!.number });
    return "more";
  }
}

async function work(job: Job) {
  switch (job.type) {
    case "poll":
      return poll(job);
    case "sync":
      await syncDevices();
      await enqueue({ type: "rematch" });
      return;
    case "seed": {
      const records = await seedDemo(job.actor);
      for (const number of records) await enqueue({ type: "match", number });
      await enqueue({ type: "rematch" });
      await allConnections();
      return;
    }
    case "reset":
      await resetDemo(job.actor);
      await enqueue({ type: "rematch" });
      return;
    case "match":
      await matchInventory(job.number);
      await allConnections();
      return;
    case "rematch":
      return rematch(job);
    case "open":
      await prepareCampaign(job.number, job.actor, job.includeProbable);
      if ((await applyCampaign(job.number, job.actor)) === "more") {
        await enqueue(job);
        return "more";
      }
      return;
    case "close":
      if ((await finishCampaign(job.number, job.actor)) === "more") {
        await enqueue(job);
        return "more";
      }
      return;
    case "graph":
      if (await syncConnection(job.id)) {
        await enqueue(job);
        return "more";
      }
  }
}

// Forge measures the serialized result, so a handler must never return undefined.
export async function handler(event: AsyncEvent) {
  await migrate();
  const job = jobSchema.parse(event.body);
  const key = jobKey(job);
  const prior = await setting<JobStatus>(key);
  if (prior?.phase === "done" && prior.eventId === event.eventId) return true;
  const status = (phase: JobStatus["phase"], message = "") =>
    saveSetting(key, { phase, at: stamp(), message, eventId: event.eventId });
  try {
    await status("working");
    const outcome = await work(job);
    if (outcome !== "more") await status("done");
    await notify();
  } catch (error) {
    const info = fromError(error);
    console.warn(
      JSON.stringify({
        requestId: event.eventId,
        job: job.type,
        code: info.code,
        detail: describe(error),
      }),
    );
    await status("error", info.message);
    await notify();
    if (
      (event.retryContext?.retryCount ?? 0) < 3 &&
      ["rate-limit", "upstream", "internal"].includes(info.code)
    ) {
      return new InvocationError({
        retryAfter: 120,
        retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
      });
    }
  }
  return true;
}
