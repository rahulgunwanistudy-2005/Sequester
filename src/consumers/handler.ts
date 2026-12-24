import {
  type AsyncEvent,
  InvocationError,
  InvocationErrorCode,
} from "@forge/events";
import { publishGlobal } from "@forge/realtime";
import {
  migrate,
  rows,
  saveSetting,
  setting,
  settings,
  sqlRequests,
  stamp,
} from "../db/sql";
import { describe, DomainError, fromError } from "../shared/errors";
import { seedDemo, resetDemo } from "../services/assets/demo";
import { syncDevices } from "../services/assets/inventory";
import {
  applyCampaign,
  finishCampaign,
  prepareCampaign,
  type Setup,
} from "../services/campaign/service";
import { daysAgo } from "../services/fda/client";
import { cacheRecalls, liveFDA } from "../services/fda/store";
import { syncConnection } from "../services/graph/sync";
import { dueNotices, matchNotices } from "../services/matcher/repository";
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

/** The scheduler asks this first, so an early tick never starts a job. */
export async function pollDue() {
  const saved = await settings("poll-last", "setup");
  const last = saved<{ at: string }>("poll-last");
  const hours = saved<Setup>("setup")?.pollHours ?? 1;
  return {
    last,
    due:
      !last || Date.now() - Date.parse(last.at) >= hours * 3_600_000 - 60_000,
  };
}

async function poll(job: Extract<Job, { type: "poll" }>) {
  const { last, due } = await pollDue();
  if (!job.force && !job.from && !due) return;
  const from = job.from ?? daysAgo(last ? 14 : 90);
  const to = job.to ?? daysAgo(0);
  const skip = job.skip ?? 0;
  const fda = await liveFDA();
  const page = await fda.page(
    "report_date:[" + from + " TO " + to + "]",
    skip,
    100,
  );
  await cacheRecalls(page.records);
  await matchNotices(page.records.map(({ recall }) => recall.number));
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

const rematchPage = 120;
async function rematch(job: Extract<Job, { type: "rematch" }>) {
  const list = await dueNotices(
    job.before ?? "",
    daysAgo(90).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3"),
    rematchPage,
  );
  await matchNotices(list);
  if (list.length === rematchPage) {
    await enqueue({ type: "rematch", before: list.at(-1)! });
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
      await matchNotices([job.number]);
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
  const before = sqlRequests();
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
    console.info(
      JSON.stringify({
        job: job.type,
        sqlRequests: sqlRequests() - before,
      }),
    );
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
