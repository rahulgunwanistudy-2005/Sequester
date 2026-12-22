import { useState } from "react";
import type {
  Campaign,
  CampaignItem,
  Remedy,
} from "../../../src/shared/domain";
import {
  closeGate,
  effectiveness,
  missingSteps,
} from "../../../src/services/campaign/state";
import type { JobStatus } from "../../../src/consumers/handler";
import { request } from "../api";
import {
  Button,
  Dialog,
  Flag,
  Notice,
  Spinner,
  useAction,
  useData,
} from "../ui";

const remedies: [Remedy, string][] = [
  ["removed", "Removed"],
  ["repaired", "Repaired"],
  ["software-updated", "Software updated"],
  ["returned-to-vendor", "Returned to vendor"],
  ["not-found-escalated", "Not found · escalated"],
];

function Checklist({
  number,
  item,
  state,
  refresh,
}: {
  number: string;
  item: CampaignItem;
  state: Campaign["state"];
  refresh: () => void;
}) {
  const action = useAction();
  const [editing, setEditing] = useState(false);
  const [remedy, setRemedy] = useState<Remedy | "">(item.remedy);
  const [note, setNote] = useState(item.note);
  const update = (event: Record<string, unknown>) =>
    void action.run(async () => {
      await request("item", { number, id: item.device.id, update: event });
      setEditing(false);
      refresh();
    });
  return (
    <div className="checklist-row">
      <div>
        <strong className="mono">{item.device.assetTag}</strong>
        <small>{item.device.location || "Location detail unavailable"}</small>
      </div>
      <div className="step-track">
        <Flag kind={item.locatedAt ? "success" : "neutral"}>
          {item.remedy === "not-found-escalated"
            ? "Escalated"
            : item.locatedAt
              ? "Located"
              : "Locate"}
        </Flag>
        <Flag kind={item.sequesteredAt ? "danger" : "neutral"}>
          {item.sequesteredAt ? "Hold applied" : "Hold pending"}
        </Flag>
        <Flag kind={item.remedy ? "success" : "neutral"}>
          {remedies.find(([key]) => key === item.remedy)?.[1] ?? "Remedy"}
        </Flag>
        <Flag kind={item.verifiedAt ? "success" : "neutral"}>
          {item.verifiedAt ? "Verified" : "Verify"}
        </Flag>
      </div>
      {state === "open" && (
        <div className="row-actions">
          {(!item.locatedAt || item.remedy === "not-found-escalated") && (
            <Button
              onClick={() => update({ step: "locate" })}
              isLoading={action.busy}
            >
              Mark located
            </Button>
          )}
          <Button
            onClick={() => {
              setRemedy(item.remedy);
              setNote(item.note);
              setEditing(true);
            }}
          >
            {item.remedy ? "Edit remedy" : "Record remedy"}
          </Button>
          {item.remedy && !item.verifiedAt && (
            <Button
              appearance="primary"
              onClick={() => update({ step: "verify" })}
              isLoading={action.busy}
            >
              Verify
            </Button>
          )}
        </div>
      )}
      {action.error && !editing && (
        <Notice kind="danger">{action.error}</Notice>
      )}
      {editing && (
        <Dialog
          title={"Record remedy for " + item.device.assetTag}
          detail="Record the action taken by clinical engineering."
          action="Save remedy"
          onClose={() => setEditing(false)}
          busy={action.busy}
          submit={() => update({ step: "remedy", remedy, note })}
        >
          <label className="field">
            Remedy
            <select
              aria-label="Remedy"
              value={remedy}
              onChange={(e) => setRemedy(e.target.value as Remedy | "")}
            >
              <option value="">Select a remedy</option>
              {remedies.map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Evidence or escalation notes
            <textarea
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {action.error && <Notice kind="danger">{action.error}</Notice>}
        </Dialog>
      )}
    </div>
  );
}

export function CampaignView({
  campaign,
  refresh,
  issue = false,
  opening,
  closing,
}: {
  campaign: Campaign;
  refresh: () => void;
  issue?: boolean;
  opening?: JobStatus;
  closing?: JobStatus;
}) {
  const action = useAction();
  const totals = effectiveness(campaign);
  const gate = closeGate(campaign);
  const [confirm, setConfirm] = useState(false);
  const lanes = new Map<string, CampaignItem[]>();
  for (const item of campaign.items) {
    const group = lanes.get(item.device.department) ?? [];
    group.push(item);
    lanes.set(item.device.department, group);
  }

  const close = () =>
    void action.run(async () => {
      await request("close", { number: campaign.recallNumber });
      setConfirm(false);
      refresh();
    });
  const csv = () =>
    void action.run(async () => {
      const source = await request<string>("csv", {
        number: campaign.recallNumber,
      });
      const url = URL.createObjectURL(
        new Blob([source], { type: "text/csv;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "sequester-" + campaign.recallNumber + ".csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 500);
    });
  return (
    <section className="campaign" aria-label="Recall campaign">
      <div className="section-head">
        <div>
          <h2>
            Campaign <span className="mono">{campaign.recallNumber}</span>
          </h2>
          {campaign.parentKey && (
            <p>
              Jira work item{" "}
              <strong className="mono">{campaign.parentKey}</strong>
            </p>
          )}
        </div>
        <Flag kind={campaign.state === "closed" ? "success" : "info"}>
          {campaign.state}
        </Flag>
      </div>
      <div className="scoreline">
        {(
          [
            ["Located", totals.located],
            ["Sequestered", totals.sequestered],
            ["Remedied", totals.remediated],
            ["Verified", totals.verified],
          ] as const
        ).map(([label, total]) => (
          <div key={label}>
            <strong>
              {total}
              <small> / {campaign.items.length}</small>
            </strong>
            <span>{label}</span>
          </div>
        ))}
        <div>
          <strong>
            {totals.minutes === null
              ? "—"
              : totals.minutes.toLocaleString() + " min"}
          </strong>
          <span>FDA report to first hold</span>
        </div>
      </div>
      {opening?.phase === "error" && campaign.state === "opening" && (
        <Notice kind="danger">{opening.message}</Notice>
      )}
      {closing?.phase === "error" && (
        <Notice kind="danger">{closing.message}</Notice>
      )}
      {campaign.state === "opening" && opening?.phase !== "error" && (
        <Notice>
          Applying Assets holds and creating Jira department tasks.
        </Notice>
      )}
      {campaign.state === "closing" && closing?.phase !== "error" && (
        <Notice>Writing verified dispositions to Assets.</Notice>
      )}
      {action.error && !confirm && (
        <Notice kind="danger">{action.error}</Notice>
      )}
      {[...lanes].map(([department, items]) => (
        <section className="panel department-lane" key={department}>
          <div className="section-head">
            <h3>{department}</h3>
            <small>
              {items.filter((item) => !missingSteps(item).length).length} of{" "}
              {items.length} verified
            </small>
          </div>
          {items.map((item) => (
            <Checklist
              key={item.device.id}
              number={campaign.recallNumber}
              item={item}
              state={campaign.state}
              refresh={refresh}
            />
          ))}
        </section>
      ))}
      {!issue && (
        <div className="panel close-gate">
          <div>
            <h3>Close gate</h3>
            <p>
              {campaign.state === "closed"
                ? "Campaign closed. The audit evidence is ready to export."
                : gate.allowed
                  ? "All devices have a verified disposition."
                  : gate.pending.length
                    ? gate.pending.length +
                      " device" +
                      (gate.pending.length === 1 ? " needs" : "s need") +
                      " checklist evidence."
                    : "Wait for campaign setup to finish."}
            </p>
            {campaign.state === "open" && gate.pending.length > 0 && (
              <p className="muted">
                {gate.pending[0]!.assetTag}:{" "}
                {gate.pending[0]!.missing.join(", ")}.
              </p>
            )}
          </div>
          <div className="actions">
            <Button onClick={csv} isLoading={action.busy}>
              Export audit CSV
            </Button>
            {campaign.state !== "closed" && (
              <Button
                appearance="primary"
                isDisabled={!gate.allowed && closing?.phase !== "error"}
                onClick={() => setConfirm(true)}
              >
                {campaign.state === "closing"
                  ? "Retry close"
                  : "Close campaign"}
              </Button>
            )}
          </div>
        </div>
      )}
      {confirm && (
        <Dialog
          title="Close this recall campaign?"
          detail="Verified remedies will update Assets. Escalated devices stay on hold."
          action="Close campaign"
          busy={action.busy}
          onClose={() => setConfirm(false)}
          submit={close}
        >
          {action.error && <Notice kind="danger">{action.error}</Notice>}
        </Dialog>
      )}
    </section>
  );
}

export default function IssuePage() {
  const state = useData<Campaign | null>("issueCampaign", {}, true);
  return (
    <main className="compact">
      {state.error ? (
        <Notice kind="danger">
          {state.error}{" "}
          <Button onClick={() => void state.refresh()}>Retry</Button>
        </Notice>
      ) : state.loading && state.data === undefined ? (
        <Spinner label="Loading campaign…" />
      ) : state.data ? (
        <CampaignView
          campaign={state.data}
          refresh={() => void state.refresh()}
          issue
        />
      ) : (
        <Notice>This Jira work item has no Sequester campaign.</Notice>
      )}
    </main>
  );
}
