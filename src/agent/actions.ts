import { z } from "zod";
import { enqueue } from "../consumers/jobs";
import { migrate } from "../db/sql";
import { admin, team, type Context } from "../resolvers/access";
import { DomainError, fromError } from "../shared/errors";
import { campaignOpen, classification, identifier } from "../shared/input";
import { requirePermissions } from "../services/atlassian";
import { findDevice } from "../services/assets/inventory";
import { deviceStatus, setup } from "../services/campaign/service";
import { recallNumber } from "../services/fda/client";
import { recallFeed } from "../services/fda/store";
import { listMatches } from "../services/matcher/repository";

// Actions receive the platform context, which names the user under "principal".
const invocation = z.object({
  principal: z.object({ accountId: z.string() }).optional(),
});
const caller = (context: unknown): Context => ({
  accountId: invocation.parse(context).principal?.accountId,
});

async function run(work: () => Promise<unknown>) {
  try {
    await migrate();
    return await work();
  } catch (error) {
    return error instanceof z.ZodError
      ? { error: "Enter a valid asset tag, serial or FDA recall number." }
      : fromError(error);
  }
}

export const check = (payload: unknown, context: unknown) =>
  run(async () => {
    await team(caller(context));
    const { assetTagOrSerial } = z
      .object({ assetTagOrSerial: identifier })
      .parse(payload);
    return {
      ...(await deviceStatus(assetTagOrSerial)),
      interpretation:
        "Local recall evidence only. A clear result applies to the current register and does not determine clinical safety.",
    };
  });
export const active = (payload: unknown, context: unknown) =>
  run(async () => {
    await team(caller(context));
    const filters = z
      .object({ classification: classification.optional() })
      .parse(payload);
    return recallFeed({ ...filters, status: "Ongoing" });
  });
export const explain = (payload: unknown, context: unknown) =>
  run(async () => {
    await team(caller(context));
    const { number, assetTag } = z
      .object({ number: recallNumber, assetTag: identifier })
      .parse(payload);
    const device = await findDevice(assetTag);
    if (!device)
      throw new DomainError("missing", "No asset with that tag was found.");
    const [match] = await listMatches(number, { target: device.id });
    if (!match)
      throw new DomainError(
        "missing",
        "There is no current result for this asset and recall.",
      );
    return {
      number,
      assetTag,
      tier: match.tier,
      evidence: match.evidence,
      decision: match.decision,
    };
  });
export const open = (payload: unknown, context: unknown) =>
  run(async () => {
    const { number, includeProbable } = campaignOpen.parse(payload);
    const actor = await admin(caller(context));
    const { project } = await setup();
    if (!project)
      throw new DomainError(
        "missing",
        "Choose a JSM project in Sequester setup first.",
      );
    await requirePermissions(
      ["BROWSE_PROJECTS", "EDIT_ISSUES", "CREATE_ISSUES"],
      project,
    );
    await enqueue({ type: "open", number, actor, includeProbable });
    return { status: "queued", number };
  });
