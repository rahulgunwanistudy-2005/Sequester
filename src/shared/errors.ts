export type ErrorCode =
  "input" | "permission" | "missing" | "conflict" | "upstream" | "rate-limit";

export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; code: ErrorCode | "internal"; message: string };
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

/** Short diagnostic for app logs. Never returned to the browser. */
export function describe(error: unknown) {
  if (!(error instanceof Error)) return "unknown";
  const cause =
    error.cause instanceof Error ? " <- " + error.cause.message : "";
  const { code, context } = error as { code?: unknown; context?: unknown };
  const extra = code ? " " + JSON.stringify({ code, context }) : "";
  return (error.name + ": " + error.message + cause + extra).slice(0, 500);
}

export function fromError(
  error: unknown,
): Extract<Result<never>, { ok: false }> {
  if (error instanceof DomainError)
    return { ok: false, code: error.code, message: error.message };
  return {
    ok: false,
    code: "internal",
    message: "Sequester could not complete this request. Try again.",
  };
}
