import { z } from "zod";
import { DomainError } from "../../shared/errors";
import { jira } from "../atlassian";
import { audited } from "../audit/ledger";
import type { Device, Recall } from "../../shared/domain";

const key = z.object({ key: z.string() });
const createTypes = z.object({
  issueTypes: z
    .array(
      z.object({
        id: z.string(),
        subtask: z.boolean(),
        hierarchyLevel: z.number().optional(),
      }),
    )
    .optional(),
  values: z
    .array(
      z.object({
        id: z.string(),
        subtask: z.boolean(),
        hierarchyLevel: z.number().optional(),
      }),
    )
    .optional(),
});
const text = (value: string) => ({ type: "text", text: value });
const paragraph = (value: string) => ({
  type: "paragraph",
  content: [text(value || "—")],
});
const document = (...content: object[]) => ({
  type: "doc",
  version: 1,
  content,
});
const row = (values: string[], header = false) => ({
  type: "tableRow",
  content: values.map((value) => ({
    type: header ? "tableHeader" : "tableCell",
    content: [paragraph(value)],
  })),
});

export async function campaignIssues(
  project: string,
  recall: Recall,
  actor: string,
) {
  const { issueTypes, values } = await jira(
    "/rest/api/3/issue/createmeta/" +
      encodeURIComponent(project) +
      "/issuetypes?maxResults=50",
    createTypes,
  );
  const types = issueTypes ?? values ?? [];
  const parent = types.find(
    (type) =>
      !type.subtask &&
      (type.hierarchyLevel === undefined || type.hierarchyLevel === 0),
  );
  const child = types.find((type) => type.subtask);
  if (!parent || !child)
    throw new DomainError(
      "conflict",
      "Enable a standard issue type and a subtask type in the configured JSM project.",
    );

  async function ensure(slot: string, fields: Record<string, unknown>) {
    const label = ("sequester-" + recall.number + "-" + slot).toLowerCase();
    const search = async () => {
      const matches = await jira(
        "/rest/api/3/search/jql",
        z.object({ issues: z.array(key) }),
        {
          method: "POST",
          body: {
            jql: 'project = "' + project + '" AND labels = "' + label + '"',
            fields: ["key"],
            maxResults: 2,
          },
        },
      );
      if (matches.issues.length > 1)
        throw new DomainError(
          "conflict",
          "More than one Jira work item exists for " + label + ".",
        );
      return matches.issues[0];
    };
    return (
      await audited({
        id: "jira:" + project + ":" + label,
        actor,
        action: "Create Jira work item",
        target: label,
        create: true,
        after: { summary: fields.summary, project },
        reconcile: search,
        apply: () =>
          jira("/rest/api/3/issue", key, {
            method: "POST",
            body: {
              fields: { ...fields, labels: [label], project: { key: project } },
            },
          }),
      })
    ).key;
  }

  return {
    parent: () =>
      ensure("parent", {
        summary: (
          "RECALL " +
          recall.number +
          " · " +
          recall.classification +
          " · " +
          recall.firm
        ).slice(0, 255),
        issuetype: { id: parent.id },
        description: document(paragraph(recall.reason.slice(0, 7000))),
      }),
    department: (
      parentKey: string,
      id: string,
      name: string,
      devices: Device[],
    ) =>
      ensure(id, {
        summary: (
          recall.number +
          " · " +
          name +
          " · " +
          devices.length +
          " devices"
        ).slice(0, 255),
        issuetype: { id: child.id },
        parent: { key: parentKey },
        ...(devices[0]?.assignee
          ? { assignee: { accountId: devices[0].assignee } }
          : {}),
        description: document(
          paragraph("Record each device’s disposition in the Sequester panel."),
          {
            type: "table",
            attrs: { isNumberColumnEnabled: false, layout: "default" },
            content: [
              row(["Asset tag", "Serial", "Location"], true),
              ...devices.map((device) =>
                row([device.assetTag, device.serial, device.location]),
              ),
            ],
          },
        ),
      }),
  };
}

export async function checkProject(project: string) {
  const projectInfo = await jira(
    "/rest/api/3/project/" + encodeURIComponent(project),
    z.object({ projectTypeKey: z.string() }),
  );
  if (projectInfo.projectTypeKey !== "service_desk")
    throw new DomainError("input", "Choose a Jira Service Management project.");
}

export async function completeIssue(issue: string, actor: string) {
  const path = "/rest/api/3/issue/" + encodeURIComponent(issue);
  const category = z.object({ statusCategory: z.object({ key: z.string() }) });
  const details = z.object({ fields: z.object({ status: category }) });
  const transitions = z.object({
    transitions: z.array(z.object({ id: z.string(), to: category })),
  });
  const completed = async () => {
    const current = await jira(path + "?fields=status", details);
    return current.fields.status.statusCategory.key === "done"
      ? true
      : undefined;
  };
  await audited({
    id: "jira:close:" + issue,
    actor,
    action: "Close Jira work item",
    target: issue,
    after: "done",
    reconcile: completed,
    apply: async () => {
      const options = await jira(path + "/transitions", transitions);
      const done = options.transitions.find(
        ({ to }) => to.statusCategory.key === "done",
      );
      if (!done)
        throw new DomainError(
          "conflict",
          "No Done transition is available on " +
            issue +
            ". Complete the Jira work item, then retry close.",
        );
      await jira(path + "/transitions", z.undefined(), {
        method: "POST",
        body: { transition: { id: done.id } },
      });
      return true;
    },
  });
}
