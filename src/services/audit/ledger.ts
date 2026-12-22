import { rows, stamp, unpack, write } from "../../db/sql";
import { DomainError } from "../../shared/errors";

interface Intent<T> {
  id: string;
  actor: string;
  action: string;
  target: string;
  before?: unknown;
  after?: unknown;
  apply: () => Promise<T>;
  reconcile?: () => Promise<T | undefined>;
  create?: boolean;
}

export async function audited<T>(intent: Intent<T>): Promise<T> {
  const [existing] = await rows<{
    status: string;
    at: string;
    result_json: T | string;
  }>("SELECT status,at,result_json FROM audit WHERE id=?", intent.id);
  if (existing?.status === "done") return unpack(existing.result_json);
  const recovered = intent.reconcile && (await intent.reconcile());
  if (existing && recovered !== undefined) {
    await finish(intent.id, recovered);
    return recovered;
  }
  if (
    existing?.status === "pending" &&
    intent.create &&
    Date.now() - Date.parse(existing.at) < 120_000
  ) {
    throw new DomainError(
      "conflict",
      "Waiting for Atlassian to index the previous create request. Retry in two minutes.",
    );
  }
  await write(
    `INSERT INTO audit (id,at,actor,action,target,before_json,after_json,status) VALUES (?,?,?,?,?,?,?,'pending')
     ON DUPLICATE KEY UPDATE at=VALUES(at),status=VALUES(status),before_json=VALUES(before_json),after_json=VALUES(after_json)`,
    intent.id,
    stamp(),
    intent.actor,
    intent.action,
    intent.target,
    JSON.stringify(intent.before ?? null),
    JSON.stringify(intent.after ?? null),
  );
  let result: T;
  try {
    result = recovered !== undefined ? recovered : await intent.apply();
  } catch (error) {
    // A definite refusal wrote nothing, so a retry does not need to wait.
    if (
      error instanceof DomainError &&
      ["input", "permission", "missing", "rate-limit"].includes(error.code)
    )
      await write("UPDATE audit SET status='rejected' WHERE id=?", intent.id);
    throw error;
  }
  await finish(intent.id, result);
  return result;
}

async function finish(id: string, result: unknown) {
  await write(
    "UPDATE audit SET status='done',result_json=? WHERE id=?",
    JSON.stringify(result ?? null),
    id,
  );
}
