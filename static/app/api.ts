import type { Result } from "../../src/shared/errors";

export type Surface = "home" | "admin" | "issue" | "portal" | "swatches";
export async function surface(): Promise<Surface> {
  if (import.meta.env.DEV && window.parent === window) {
    const selection = new URLSearchParams(location.search).get("surface");
    if (
      selection === "admin" ||
      selection === "issue" ||
      selection === "portal" ||
      selection === "swatches"
    )
      return selection;
    return "home";
  }
  const { view } = await import("@forge/bridge");
  const context = await view.getContext();
  const key = context.moduleKey;
  if (key === "sequester-admin") return "admin";
  if (key === "sequester-issue") return "issue";
  if (key === "sequester-portal") return "portal";
  return "home";
}

export const isPreview = import.meta.env.DEV && window.parent === window;
export async function request<T>(
  name: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  if (isPreview) {
    const { preview } = await import("./preview");
    return preview(name, payload) as T;
  }
  const { invoke } = await import("@forge/bridge");
  const response = await invoke<Result<T>>(name, payload);
  const result = (
    "result" in response ? response.result : response
  ) as Result<T>;
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

export async function observe(refresh: () => void) {
  if (isPreview) {
    window.addEventListener("sequester-preview", refresh);
    return () => window.removeEventListener("sequester-preview", refresh);
  }
  const { realtime } = await import("@forge/bridge");
  const subscription = await realtime.subscribeGlobal(
    "sequester-change",
    refresh,
  );
  return () => subscription.unsubscribe();
}
