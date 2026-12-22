import api, { assumeTrustedRoute } from "@forge/api";
import { z } from "zod";
import { DomainError } from "../shared/errors";

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
export async function jira<T>(
  path: string,
  schema: z.ZodType<T>,
  options: {
    method?: string;
    body?: unknown;
    user?: boolean;
    assets?: boolean;
  } = {},
): Promise<T> {
  const client = options.user ? api.asUser() : api.asApp();
  const init = {
    method: options.method ?? "GET",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
    redirect: "manual" as const,
  };
  let response = await client.requestJira(assumeTrustedRoute(path), init);
  if (options.assets && redirectStatuses.has(response.status)) {
    const location = response.headers.get("Location") ?? "";
    const newURL = new URL(location, "https://api.atlassian.com");
    const match =
      /^(?:\/ex\/jira\/[\w-]+)?(\/jsm\/assets\/workspace\/[\w-]+\/v1\/[\w/-]+)$/.exec(
        newURL.pathname,
      );
    if (!location || newURL.origin !== "https://api.atlassian.com" || !match) {
      throw new DomainError(
        "upstream",
        "Assets returned an unexpected redirect.",
      );
    }
    response = await client.requestJira(
      assumeTrustedRoute(match[1] + newURL.search),
      init,
    );
  }
  if (response.status === 401 || response.status === 403)
    throw new DomainError(
      "permission",
      (options.assets ? "Assets" : "Jira") +
        " denied access. Check site and app permissions.",
    );
  if (response.status === 404)
    throw new DomainError(
      "missing",
      (options.assets ? "Assets object or workspace" : "Jira resource") +
        " was not found.",
    );
  if (response.status === 429)
    throw new DomainError(
      "rate-limit",
      "Atlassian is limiting requests. Sequester can retry this action.",
    );
  if (!response.ok)
    throw new DomainError(
      "upstream",
      (options.assets ? "Assets" : "Jira") +
        " rejected a request (HTTP " +
        response.status +
        ").",
    );
  const parsed = schema.safeParse(
    response.status === 204 ? undefined : await response.json(),
  );
  if (!parsed.success)
    throw new DomainError(
      "upstream",
      (options.assets ? "Assets" : "Jira") +
        " returned an unexpected response.",
    );
  return parsed.data;
}

const permissions = z.object({
  permissions: z.record(z.string(), z.object({ havePermission: z.boolean() })),
});
export async function requirePermissions(keys: string[], projectKey?: string) {
  const query = new URLSearchParams({ permissions: keys.join(",") });
  if (projectKey) query.set("projectKey", projectKey);
  const data = await jira("/rest/api/3/mypermissions?" + query, permissions, {
    user: true,
  });
  if (!keys.every((key) => data.permissions[key]?.havePermission)) {
    throw new DomainError(
      "permission",
      "Your Jira account does not have access to this action.",
    );
  }
}
