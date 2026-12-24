import { z } from "zod";
import { migrate, setting } from "../db/sql";
import { pollDue } from "../consumers/handler";
import { enqueue } from "../consumers/jobs";
import type { AssetsConfig } from "../services/assets/schema";
import { connectionChanged } from "../services/graph/sync";

export async function hourly() {
  await migrate();
  if ((await pollDue()).due) await enqueue({ type: "poll" });
  return true;
}
export async function nightly() {
  await migrate();
  if (await setting<AssetsConfig>("assets")) await enqueue({ type: "sync" });
  return true;
}
const graphEvent = z.object({
  action: z.enum(["CREATED", "UPDATED", "DELETED"]),
  name: z.string(),
  connectionId: z.string().min(1).max(128),
});
export async function graphConnection(input: unknown) {
  await migrate();
  const body =
    input && typeof input === "object" && "body" in input ? input.body : input;
  const event = graphEvent.parse(
    typeof body === "string" ? JSON.parse(body) : body,
  );
  await connectionChanged(event.connectionId, event.action !== "DELETED");
  if (event.action !== "DELETED") {
    await enqueue({ type: "graph", id: event.connectionId });
    await enqueue({ type: "poll" });
  }
  return { statusCode: 200, body: "Connection recorded" };
}
