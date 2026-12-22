import { useState } from "react";
import type { JobStatus } from "../../../src/consumers/handler";
import type { Setup } from "../../../src/services/campaign/service";
import type { InventoryPointer } from "../../../src/services/assets/inventory";
import { request } from "../api";
import {
  Button,
  Dialog,
  Flag,
  moment,
  Notice,
  Spinner,
  useAction,
  useData,
} from "../ui";

interface Admin {
  config: Setup;
  assets?: { workspaceId: string; schemaId: string };
  assetsAccess: boolean;
  inventory?: InventoryPointer;
  poll?: { at: string };
  jobs: Record<string, JobStatus | undefined>;
  hasKey: boolean;
  graph: { last_run_at: string; objects_sent: number; error: string }[];
  audit: {
    at: string;
    actor: string;
    action: string;
    target: string;
    status: string;
  }[];
}
function Settings({ data, refresh }: { data: Admin; refresh: () => void }) {
  const action = useAction();
  const [saved, setSaved] = useState(false);
  return (
    <section className="panel content-panel">
      <h2>Site settings</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const departmentAssignees = Object.fromEntries(
            String(form.get("assignees"))
              .split("\n")
              .filter((line) => line.trim())
              .map((line) => {
                const [id, user] = line.split("=");
                return [id?.trim(), user?.trim()];
              }),
          );
          void action.run(async () => {
            await request("settings", {
              project: form.get("project"),
              pollHours: Number(form.get("poll")),
              apiKey: form.get("key"),
              portalRequestType: form.get("portal")
                ? Number(form.get("portal"))
                : undefined,
              departmentAssignees,
            });
            setSaved(true);
            refresh();
          });
        }}
      >
        <div className="form-grid">
          <label className="field">
            JSM project key
            <input
              name="project"
              required
              defaultValue={data.config.project}
              placeholder="BIOMED"
            />
            <small>
              Use a service project with standard issues and subtasks enabled.
            </small>
          </label>
          <label className="field">
            Hours between FDA polls
            <input
              name="poll"
              type="number"
              min={1}
              max={24}
              defaultValue={data.config.pollHours}
              required
            />
          </label>
          <label className="field">
            Portal request type ID
            <input
              name="portal"
              type="number"
              min={1}
              defaultValue={data.config.portalRequestType}
              placeholder="Optional"
            />
            <small>
              Use the ID of the Report a device problem request type.
            </small>
          </label>
          <label className="field">
            openFDA API key
            <input
              name="key"
              type="password"
              autoComplete="new-password"
              placeholder={data.hasKey ? "Key stored" : "Optional"}
            />
            <small>Leave blank to retain the current setting.</small>
          </label>
        </div>
        <label className="field">
          Department assignee overrides
          <textarea
            name="assignees"
            defaultValue={Object.entries(data.config.departmentAssignees)
              .map(([id, account]) => id + "=" + account)
              .join("\n")}
            placeholder="One department ID=Atlassian account ID per line"
          />
        </label>
        {action.error && <Notice kind="danger">{action.error}</Notice>}
        {saved && (
          <Notice kind="success">
            Settings saved. Campaigns require human confirmation.
          </Notice>
        )}
        <Button appearance="primary" type="submit" isLoading={action.busy}>
          Save settings
        </Button>
      </form>
    </section>
  );
}

export default function AdminPage() {
  const state = useData<Admin>("admin", {}, true);
  const action = useAction();
  const [reset, setReset] = useState(false);
  const [pending, setPending] = useState("");
  const data = state.data;
  const commands = [
    ["init", "Create Assets schema"],
    ["seed", "Create demo hospital"],
    ["poll", "Poll FDA"],
    ["reset", "Reset demo"],
  ] as const;
  const run = (type: (typeof commands)[number][0]) =>
    void action.run(async () => {
      if (type === "init") {
        while (!(await request<{ done: boolean }>("createSchema")).done);
        await state.refresh();
        return;
      }
      await request("adminJob", { type });
      setReset(false);
      setPending(type);
      void state.refresh();
    });
  return (
    <main className="workspace admin">
      <header className="page-head">
        <div>
          <div className="section-label">Site administration</div>
          <h1>Sequester setup</h1>
          <p>
            Connect a service project, create the equipment schema, and check
            ingestion.
          </p>
        </div>
        <Button onClick={() => void state.refresh()}>Refresh</Button>
      </header>
      {state.error && <Notice kind="danger">{state.error}</Notice>}
      {state.loading && !data && <Spinner label="Loading setup…" />}
      {data && (
        <>
          <div className="setup-grid">
            <section className="panel content-panel">
              <h2>Setup checklist</h2>
              <dl className="setup-list">
                <div>
                  <dt>Assets workspace</dt>
                  <dd>
                    <Flag kind={data.assets ? "success" : "neutral"}>
                      {data.assets ? "Connected" : "Pending"}
                    </Flag>
                  </dd>
                </div>
                <div>
                  <dt>Medical equipment schema</dt>
                  <dd>
                    {data.assets
                      ? "SEQ / " + data.assets.schemaId
                      : "Create schema"}
                  </dd>
                </div>
                <div>
                  <dt>Assets role</dt>
                  <dd>
                    <Flag kind={data.assetsAccess ? "success" : "warning"}>
                      {data.assetsAccess ? "Granted" : "Grant in Assets"}
                    </Flag>
                  </dd>
                </div>
                <div>
                  <dt>JSM project</dt>
                  <dd>{data.config.project || "Choose a project"}</dd>
                </div>
                <div>
                  <dt>Teamwork Graph</dt>
                  <dd>
                    <Flag kind={data.graph.length ? "success" : "neutral"}>
                      {data.graph.length
                        ? "Connected"
                        : "Connect in Atlassian Admin"}
                    </Flag>
                  </dd>
                </div>
                <div>
                  <dt>Last FDA poll</dt>
                  <dd>{moment(data.poll?.at)}</dd>
                </div>
                <div>
                  <dt>Indexed devices</dt>
                  <dd>{data.inventory?.count ?? "—"}</dd>
                </div>
              </dl>
              {data.assets && !data.assetsAccess && (
                <Notice kind="warning">
                  In Assets, open the SEQ schema, then Schema configuration →
                  Roles. Add Sequester under Apps for the Users role, press
                  Enter, and refresh this page.
                </Notice>
              )}
              {data.graph.map((graph, i) => (
                <Notice key={i} kind={graph.error ? "warning" : "neutral"}>
                  {graph.error ||
                    graph.objects_sent +
                      " public notice writes · " +
                      moment(graph.last_run_at)}
                </Notice>
              ))}
            </section>
            <section className="panel content-panel">
              <h2>Demo hospital</h2>
              <p>
                Create native Assets objects from recent FDA notices with
                representative lots and serials. Allow several minutes for
                Assets creation and matching.
              </p>
              <div className="admin-buttons">
                {commands.map(([type, label]) => {
                  const kind = data.jobs[type]?.phase;
                  return (
                    <div key={type}>
                      <Button
                        appearance={type === "seed" ? "primary" : "default"}
                        onClick={() =>
                          type === "reset" ? setReset(true) : run(type)
                        }
                        isDisabled={
                          action.busy ||
                          kind === "working" ||
                          (type === "seed" && !data.assetsAccess)
                        }
                      >
                        {label}
                      </Button>
                      {(kind || pending === type) && (
                        <Flag
                          kind={
                            kind === "error"
                              ? "warning"
                              : kind === "done"
                                ? "success"
                                : "info"
                          }
                        >
                          {kind ?? "queued"}
                        </Flag>
                      )}
                      {data.jobs[type]?.message && (
                        <small>{data.jobs[type]?.message}</small>
                      )}
                    </div>
                  );
                })}
              </div>
              {action.error && !reset && (
                <Notice kind="danger">{action.error}</Notice>
              )}
            </section>
          </div>
          <Settings
            key={JSON.stringify(data.config)}
            data={data}
            refresh={() => void state.refresh()}
          />
          <section className="panel content-panel">
            <h2>Audit log</h2>
            {!data.audit.length ? (
              <Notice>Audited Assets and Jira writes will appear here.</Notice>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Action</th>
                      <th>Target</th>
                      <th>Actor</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.audit.map((entry, i) => (
                      <tr key={entry.at + i}>
                        <td>{moment(entry.at)}</td>
                        <td>{entry.action}</td>
                        <td className="mono">{entry.target}</td>
                        <td className="mono">{entry.actor}</td>
                        <td>
                          <Flag
                            kind={
                              entry.status === "done" ? "success" : "warning"
                            }
                          >
                            {entry.status}
                          </Flag>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {reset && (
        <Dialog
          title="Delete demo equipment?"
          detail="This deletes Sequester demo Assets objects. Equipment with campaign history or active holds is preserved."
          action="Reset demo"
          busy={action.busy}
          onClose={() => setReset(false)}
          submit={() => run("reset")}
        >
          {action.error && <Notice kind="danger">{action.error}</Notice>}
        </Dialog>
      )}
    </main>
  );
}
