import { z } from "zod";
import { DomainError } from "../shared/errors";
import { requirePermissions } from "../services/atlassian";
import { setup } from "../services/campaign/service";

export const contextShape = z.object({
  accountId: z.string().optional(),
  moduleKey: z.string().optional(),
  extension: z
    .object({
      issue: z.object({ key: z.string() }).optional(),
      request: z
        .object({
          key: z.string().optional(),
          typeId: z.coerce.number().optional(),
        })
        .optional(),
      portal: z.object({ id: z.coerce.number().optional() }).optional(),
    })
    .optional(),
});
export type Context = z.infer<typeof contextShape>;

export function actor(context: Context) {
  if (!context.accountId)
    throw new DomainError("permission", "Sign in to Jira to use Sequester.");
  return context.accountId;
}

export async function team(context: Context, edit = false) {
  const id = actor(context);
  const { project } = await setup();
  if (project)
    await requirePermissions(
      edit ? ["BROWSE_PROJECTS", "EDIT_ISSUES"] : ["BROWSE_PROJECTS"],
      project,
    );
  else await requirePermissions(["ADMINISTER"]);
  return id;
}

export async function admin(context: Context) {
  const id = actor(context);
  await requirePermissions(["ADMINISTER"]);
  return id;
}
