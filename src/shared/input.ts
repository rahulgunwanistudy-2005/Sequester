import { z } from "zod";
import { recallNumber } from "../services/fda/client";

export const identifier = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\d][\p{L}\d _./-]*$/u);
export const objectId = z.string().regex(/^\d{1,32}$/);
export const projectKey = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z\d_]{1,24}$/);
export const classification = z.enum(["Class I", "Class II", "Class III"]);
export const issueKey = z.string().regex(/^[A-Z][A-Z\d_]*-\d+$/);
export const review = z.object({
  number: recallNumber,
  id: objectId,
  decision: z.enum(["confirmed", "dismissed"]),
});
export const campaignOpen = z.object({
  number: recallNumber,
  confirmed: z.literal(true),
  includeProbable: z.boolean().default(false),
});
export const itemUpdate = z.discriminatedUnion("step", [
  z.object({ step: z.literal("locate") }),
  z.object({
    step: z.literal("remedy"),
    remedy: z.enum([
      "removed",
      "repaired",
      "software-updated",
      "returned-to-vendor",
      "not-found-escalated",
    ]),
    note: z.string().trim().max(1000),
  }),
  z.object({ step: z.literal("verify") }),
]);
