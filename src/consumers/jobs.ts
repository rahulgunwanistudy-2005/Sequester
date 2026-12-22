import { Queue } from "@forge/events";
import { z } from "zod";
import { recallNumber } from "../services/fda/client";

const actor = z.string().min(1).max(128);
const day = z.string().regex(/^\d{8}$/);
export const jobSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("poll"),
    force: z.boolean().optional(),
    from: day.optional(),
    to: day.optional(),
    skip: z.number().int().nonnegative().optional(),
  }),
  z.object({ type: z.literal("sync") }),
  z.object({ type: z.literal("seed"), actor }),
  z.object({ type: z.literal("reset"), actor }),
  z.object({ type: z.literal("match"), number: recallNumber }),
  z.object({ type: z.literal("rematch"), before: z.string().optional() }),
  z.object({
    type: z.literal("open"),
    number: recallNumber,
    actor,
    includeProbable: z.boolean(),
  }),
  z.object({ type: z.literal("close"), number: recallNumber, actor }),
  z.object({ type: z.literal("graph"), id: z.string().min(1).max(128) }),
]);
export type Job = z.infer<typeof jobSchema>;

// Matching runs share one lane because they replace each other's results.
// A hold re-reads live equipment, so it never waits behind background matching.
const matching: Job["type"][] = ["poll", "match", "rematch", "graph"];
export const lane = (job: Job) =>
  matching.includes(job.type) ? "sequester-matching" : "sequester-mutations";

const queue = new Queue({ key: "sequester-operations" });
export async function enqueue(job: Job, delayInSeconds?: number) {
  return queue.push({
    body: job,
    concurrency: { key: lane(job), limit: 1 },
    delayInSeconds,
  });
}
