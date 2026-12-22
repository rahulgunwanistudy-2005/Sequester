import { useMemo, useState } from "react";
import type {
  Campaign,
  CodeSpec,
  DateRange,
  IdentifierRule,
  RecallScope,
  Match,
  Recall,
  Source,
  Span,
  SpanRole,
  Tier,
} from "../../../src/shared/domain";
import type { JobStatus } from "../../../src/consumers/handler";
import { sourceURL } from "../../../src/services/fda/client";
import { request } from "../api";
import {
  Button,
  ClassFlag,
  day,
  Dialog,
  Notice,
  ReadFlag,
  Spinner,
  TierFlag,
  tierName,
  useAction,
  useData,
  usePolling,
} from "../ui";
import { CampaignView } from "./campaign";

interface Detail {
  recall: Recall;
  spec: CodeSpec;
  excerpted?: boolean;
  scopeCount?: number;
  summary: {
    at: string;
    current: boolean;
    inventory: number;
    counts: Partial<Record<Tier, number>>;
  };
  campaign?: Campaign | null;
  opening?: JobStatus;
  closing?: JobStatus;
  matchJob?: JobStatus;
}
const tiers: Tier[] = ["exact", "probable", "possible", "excluded"];
const roleLabels: Partial<Record<SpanRole, string>> = {
  model: "Model / catalog",
  di: "UDI-DI",
  lot: "Lot scope",
  serial: "Serial scope",
  manufacture: "Manufacture dates",
  expiry: "Expiry dates",
  all: "All units",
  software: "Software restriction",
  restriction: "Eligibility condition",
  distribution: "Distribution dates",
  context: "Source context",
  unparsed: "Review wording",
};

function AnnotatedText({
  text,
  spans,
  active,
  select,
  hover,
}: {
  text: string;
  spans: Span[];
  active: SpanRole | "";
  select: (role: SpanRole | "") => void;
  hover: (role: SpanRole | "") => void;
}) {
  const distinct = (items: Span[]) => {
    let end = 0;
    return items
      .sort((a, b) => a.start - b.start || b.end - a.end)
      .filter((span) => {
        if (span.start < end || span.end > text.length) return false;
        end = span.end;
        return true;
      });
  };
  const reviews = distinct(spans.filter((span) => span.role === "unparsed"));
  const parsed = distinct(spans.filter((span) => span.role !== "unparsed"));
  let review = 0;
  const clean = parsed.flatMap((span) => {
    let start = span.start;
    const rest: Span[] = [];
    while (reviews[review] && reviews[review]!.end <= start) review++;
    while (reviews[review] && reviews[review]!.start < span.end) {
      const cover = reviews[review]!;
      if (cover.start > start) rest.push({ ...span, start, end: cover.start });
      start = cover.end;
      if (start >= span.end) break;
      review++;
    }
    if (start < span.end) rest.push({ ...span, start });
    return rest;
  });
  const ordered = [...clean, ...reviews].sort((a, b) => a.start - b.start);
  let at = 0;
  const segments = ordered.flatMap((span) => {
    if (span.start < at || span.end > text.length) return [];
    const from = at;
    at = span.end;
    return [
      <span key={from + ":plain"}>{text.slice(from, span.start)}</span>,
      <button
        key={span.start + ":marked"}
        className={
          "annotation ann-" +
          span.role +
          (active === span.role ? " active" : "")
        }
        title={span.label}
        aria-label={span.label + ": " + text.slice(span.start, span.end)}
        aria-pressed={active === span.role}
        onPointerEnter={() => hover(span.role)}
        onPointerLeave={() => hover("")}
        onFocus={() => hover(span.role)}
        onBlur={() => hover("")}
        onClick={() => select(active === span.role ? "" : span.role)}
      >
        {text.slice(span.start, span.end)}
      </button>,
    ];
  });
  return (
    <div className="annotated-text">
      {segments}
      {text.slice(at)}
    </div>
  );
}

const intervalLabel = ({ from, to }: DateRange) =>
  !from
    ? "Through " + to
    : !to
      ? "From " + from
      : from === to
        ? from
        : from + " to " + to;

const boundLabels = {
  lt: "Below",
  lte: "Up to and including",
  gt: "Above",
  gte: "At least",
};

const scopeRules = (rules: IdentifierRule[]) =>
  rules
    .map((rule) => {
      switch (rule.kind) {
        case "list":
          return rule.values.join(", ");
        case "range":
          return rule.from + " to " + rule.to;
        case "bound":
          return boundLabels[rule.operator] + " " + rule.value;
        case "prefix":
          return "Starts with " + rule.value;
        case "suffix":
          return "Ends with " + rule.value;
        case "all":
          return "All";
      }
    })
    .join(" / ");

function scopeSummary(scope: RecallScope) {
  return [
    ["Model / catalog", scope.models.join(", ")],
    [
      "UDI-DI",
      [...scope.udiDIs.map((di) => di.gtin), ...(scope.hibcDIs ?? [])].join(
        ", ",
      ),
    ],
    ["Lots", scopeRules(scope.lots)],
    ["Serials", scopeRules(scope.serials)],
    [
      "Manufacture dates",
      scope.manufactureDates?.map(intervalLabel).join(" / "),
    ],
    ["Expiry dates", scope.expiryDates?.map(intervalLabel).join(" / ")],
    [
      "Distribution dates",
      scope.distributionDates?.map(intervalLabel).join(" / "),
    ],
    ["Software", scope.software?.join(" / ")],
    [
      "Eligibility",
      scope.restrictions
        ?.map(({ wording, lot }) =>
          lot ? lot + " (" + wording + ")" : wording,
        )
        .join(" / "),
    ],
    ["Scope", scope.allUnits ? "All units" : ""],
  ].filter(([, value]) => !!value);
}

function Reading({
  recall,
  spec,
  excerpted,
  scopeCount,
  active,
  select,
  hover,
}: {
  recall: Recall;
  spec: CodeSpec;
  excerpted?: boolean;
  scopeCount?: number;
  active: SpanRole | "";
  select: (role: SpanRole | "") => void;
  hover: (role: SpanRole | "") => void;
}) {
  const sources: [Source, string][] = [
    ["code", "Code information"],
    ["moreCode", "Additional codes"],
    ["product", "Product description"],
  ];
  const roles = [
    ...new Map(
      [...spec.spans, ...spec.unparsed].map((span) => [
        span.role,
        roleLabels[span.role] ?? span.role,
      ]),
    ).entries(),
  ];
  const groups: RecallScope[] = spec.scopes?.length
    ? spec.scopes
    : [
        {
          ...spec,
          manufactureDates: spec.mfgDateRange ? [spec.mfgDateRange] : undefined,
          expiryDates: spec.expiryDateRange
            ? [spec.expiryDateRange]
            : undefined,
        },
      ];
  return (
    <section className="panel reading" aria-labelledby="reading-title">
      <header className="section-head">
        <div>
          <h2 id="reading-title">The Reading</h2>
          <p>FDA source text and the identifiers Sequester extracted.</p>
        </div>
        <ReadFlag value={spec.confidence} />
      </header>
      <div className="reading-grid">
        <div className="source">
          {sources
            .filter(([source]) => recall[source])
            .map(([source, title]) => (
              <details
                key={source}
                open={source === "code" || !recall.code ? true : undefined}
              >
                <summary>{title}</summary>
                <AnnotatedText
                  text={recall[source]}
                  spans={[...spec.spans, ...spec.unparsed].filter(
                    (span) => span.source === source,
                  )}
                  active={active}
                  select={select}
                  hover={hover}
                />
              </details>
            ))}
        </div>
        <div className="parsed">
          <h3>Parsed scope</h3>
          {groups.map((scope, index) => {
            const entries = scopeSummary(scope);
            return entries.length ? (
              <section className="scope-group" key={index}>
                {groups.length > 1 && <h4>Product scope {index + 1}</h4>}
                <dl>
                  {entries.map(([name, value]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd className="mono">{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : (
              <p key={index}>No identifiers could be extracted.</p>
            );
          })}
          {scopeCount !== undefined && scopeCount > groups.length && (
            <p>{scopeCount - groups.length} additional product scopes.</p>
          )}
          {excerpted && (
            <p className="reading-warning">
              Showing an excerpt. Open the FDA record for the complete source.
            </p>
          )}
          {spec.unparsed.length > 0 && (
            <p className="reading-warning">
              Review the dashed underlines against the original FDA notice.
            </p>
          )}
          <div className="role-legend">
            {roles.map(([role, label]) => (
              <button
                key={role}
                aria-pressed={active === role}
                className={
                  "annotation ann-" + role + (active === role ? " active" : "")
                }
                onClick={() => select(active === role ? "" : role)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function Exposure({
  matches,
  active,
  choose,
}: {
  matches: Match[];
  active: SpanRole | "";
  choose: (tier: Tier) => void;
}) {
  const departments = useMemo(() => {
    const groups = new Map<string, Match[]>();
    for (const match of matches) {
      const department = match.device.department;
      const group = groups.get(department) ?? [];
      group.push(match);
      groups.set(department, group);
    }
    return [...groups].sort(([a], [b]) => a.localeCompare(b));
  }, [matches]);
  return (
    <section className="panel exposure" aria-labelledby="exposure-title">
      <div className="section-head">
        <div>
          <h2 id="exposure-title">Exposure by department</h2>
          <p>Each mark represents one equipment record.</p>
        </div>
      </div>
      <div className="exposure-legend">
        {tiers.map((tier) => (
          <button
            className="text-button"
            key={tier}
            onClick={() => choose(tier)}
          >
            <i className={"mark " + tier} />
            {tierName(tier)}
          </button>
        ))}
      </div>
      {departments.length === 0 ? (
        <p className="muted">No department exposure in this result.</p>
      ) : (
        departments.map(([department, entries]) => {
          const grouped = tiers.flatMap((tier) =>
            entries.filter((entry) => entry.tier === tier),
          );
          return (
            <div className="exposure-lane" key={department}>
              <span>{department}</span>
              <div
                className="marks"
                aria-label={department + ", " + grouped.length + " devices"}
              >
                {grouped.slice(0, 60).map((entry) => (
                  <button
                    key={entry.device.id}
                    className={
                      "mark " +
                      entry.tier +
                      (active &&
                      !entry.evidence.some(
                        (evidence) => evidence.role === active,
                      )
                        ? " dim"
                        : "")
                    }
                    title={entry.device.assetTag + " · " + tierName(entry.tier)}
                    aria-label={
                      entry.device.assetTag + " " + tierName(entry.tier)
                    }
                    onClick={() => choose(entry.tier)}
                  />
                ))}
                {grouped.length > 60 && <span>+{grouped.length - 60}</span>}
              </div>
              <strong>{grouped.length}</strong>
            </div>
          );
        })
      )}
    </section>
  );
}

export default function RecallPage({
  number,
  back,
}: {
  number: string;
  back: () => void;
}) {
  const detail = useData<Detail>("recall", { number }, true);
  const page = useData<{ records: Match[]; next: string }>(
    "matches",
    { number },
    true,
  );
  const [extra, setExtra] = useState<{ records: Match[]; next: string } | null>(
    null,
  );
  const [selectedRole, setRole] = useState<SpanRole | "">("");
  const [hoveredRole, setHoveredRole] = useState<SpanRole | "">("");
  const activeRole = hoveredRole || selectedRole;
  const [filter, setFilter] = useState<Tier>("exact");
  const [confirm, setConfirm] = useState(false);
  const [includeProbable, setIncludeProbable] = useState(false);
  const [selected, setSelected] = useState<"evidence" | "campaign">("evidence");
  const [feedback, setFeedback] = useState("");
  const action = useAction();
  const data = detail.data;
  const refresh = () => {
    setExtra(null);
    void detail.refresh();
    void page.refresh();
  };
  const matches = [...(page.data?.records ?? []), ...(extra?.records ?? [])];
  const inTier = matches.filter((entry) => entry.tier === filter);
  const next = extra?.next ?? page.data?.next;
  const exact = Number(data?.summary.counts.exact ?? 0);
  const confirmed = matches.filter(
    (entry) => entry.tier === "probable" && entry.decision === "confirmed",
  ).length;
  const campaign = data?.campaign;
  usePolling(
    (feedback !== "" && !campaign && data?.opening?.phase !== "error") ||
      (campaign?.state === "opening" && data?.opening?.phase !== "error") ||
      (campaign?.state === "closing" && data?.closing?.phase !== "error") ||
      (!!data && !data.summary.current && data.matchJob?.phase !== "error"),
    refresh,
  );
  return (
    <>
      <div className="breadcrumb">
        <button className="text-button" onClick={back}>
          ‹ Recall register
        </button>
        <span aria-hidden="true">/</span>
        <span className="mono">{number}</span>
      </div>
      {detail.error && (
        <Notice kind="danger">
          {detail.error} <Button onClick={refresh}>Retry</Button>
        </Notice>
      )}
      {detail.loading && !data && <Spinner label="Loading recall evidence…" />}
      {data && (
        <>
          <header className="page-head recall-head">
            <div>
              <div className="recall-meta">
                <ClassFlag value={data.recall.classification} />
                <span className="mono">{number}</span>
                <span className="muted">
                  Reported {day(data.recall.reportDate)}
                </span>
              </div>
              <h1>{data.recall.firm}</h1>
              <p>{data.recall.product}</p>
            </div>
            <a
              className="external-link"
              href={sourceURL(number)}
              target="_blank"
              rel="noreferrer"
            >
              View FDA record ↗
            </a>
          </header>
          <div className="notice reason">
            <strong>Reason for recall</strong>
            <span>{data.recall.reason || "See the FDA notice."}</span>
          </div>
          <div className="section-switch">
            <div className="nav-tabs">
              <button
                aria-current={selected === "evidence" ? "page" : undefined}
                onClick={() => setSelected("evidence")}
              >
                Match evidence
              </button>
              {campaign && (
                <button
                  aria-current={selected === "campaign" ? "page" : undefined}
                  onClick={() => setSelected("campaign")}
                >
                  Campaign
                </button>
              )}
            </div>
            {(!campaign ||
              (campaign.state === "opening" &&
                data.opening?.phase === "error")) && (
              <Button
                appearance="primary"
                onClick={() => setConfirm(true)}
                isDisabled={
                  !campaign &&
                  (!data.summary.current ||
                    !data.summary.inventory ||
                    exact + confirmed === 0)
                }
              >
                {campaign
                  ? "Retry campaign setup"
                  : "Sequester and open campaign"}
              </Button>
            )}
            <Button appearance="subtle" onClick={refresh}>
              Refresh
            </Button>
          </div>
          {feedback && !campaign && <Notice>{feedback}</Notice>}
          {data.matchJob?.phase === "error" && (
            <Notice kind="danger">{data.matchJob.message}</Notice>
          )}
          {!data.summary.current && (
            <Notice kind="warning">
              Checking this notice against the current equipment index.
            </Notice>
          )}
          {data.summary.current && !data.summary.inventory && (
            <Notice>
              The equipment index is empty. Sync or seed equipment from setup.
            </Notice>
          )}
          {selected === "campaign" && campaign ? (
            <CampaignView
              campaign={campaign}
              refresh={refresh}
              opening={data.opening}
              closing={data.closing}
            />
          ) : (
            <>
              <Reading
                recall={data.recall}
                spec={data.spec}
                excerpted={data.excerpted}
                scopeCount={data.scopeCount}
                active={selectedRole}
                select={setRole}
                hover={setHoveredRole}
              />
              <Exposure
                matches={matches}
                active={activeRole}
                choose={setFilter}
              />
              <section className="panel evidence">
                <div className="section-head">
                  <div>
                    <h2>Matched equipment</h2>
                    <p>
                      Review evidence for individual devices before opening the
                      campaign.
                    </p>
                  </div>
                </div>
                <div className="nav-tabs tier-tabs">
                  {tiers.map((tier) => (
                    <button
                      aria-current={filter === tier ? "page" : undefined}
                      key={tier}
                      onClick={() => setFilter(tier)}
                    >
                      {tierName(tier)}{" "}
                      <span>{data.summary.counts[tier] ?? 0}</span>
                    </button>
                  ))}
                </div>
                {page.error && <Notice kind="danger">{page.error}</Notice>}
                {action.error && !confirm && (
                  <Notice kind="danger">{action.error}</Notice>
                )}
                {page.loading && !page.data ? (
                  <Spinner label="Loading matched equipment…" />
                ) : inTier.length === 0 ? (
                  <Notice>
                    No {tierName(filter).toLowerCase()} devices in the loaded
                    results.
                  </Notice>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Asset tag</th>
                          <th>Department</th>
                          <th>Evidence</th>
                          <th>Review</th>
                        </tr>
                      </thead>
                      <tbody>
                        {inTier.map((entry) => (
                          <tr
                            key={entry.device.id}
                            className={
                              activeRole &&
                              entry.evidence.some(
                                (item) => item.role === activeRole,
                              )
                                ? "highlight-row"
                                : ""
                            }
                          >
                            <td>
                              <strong className="mono">
                                {entry.device.assetTag}
                              </strong>
                              <small className="mono">
                                {entry.device.serial || "Serial unavailable"}
                              </small>
                            </td>
                            <td>
                              {entry.device.department}
                              <small>{entry.device.location}</small>
                            </td>
                            <td>
                              <div className="evidence-chips">
                                {entry.evidence.map((item) => (
                                  <span
                                    key={item.message}
                                    className={
                                      item.role === activeRole
                                        ? "selected-chip"
                                        : ""
                                    }
                                  >
                                    {item.message}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td>
                              {entry.tier === "probable" && !campaign ? (
                                <div className="row-actions">
                                  {entry.decision !== "confirmed" && (
                                    <Button
                                      onClick={() =>
                                        void action.run(async () => {
                                          await request("decide", {
                                            number,
                                            id: entry.device.id,
                                            decision: "confirmed",
                                          });
                                          refresh();
                                        })
                                      }
                                    >
                                      Confirm
                                    </Button>
                                  )}
                                  {entry.decision !== "dismissed" && (
                                    <Button
                                      onClick={() =>
                                        void action.run(async () => {
                                          await request("decide", {
                                            number,
                                            id: entry.device.id,
                                            decision: "dismissed",
                                          });
                                          refresh();
                                        })
                                      }
                                    >
                                      Dismiss
                                    </Button>
                                  )}
                                  {entry.decision !== "pending" && (
                                    <small>{entry.decision}</small>
                                  )}
                                </div>
                              ) : (
                                <TierFlag value={entry.tier} />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {next && (
                  <div className="pager">
                    <Button
                      isLoading={action.busy}
                      onClick={() =>
                        void action.run(async () => {
                          const more = await request<{
                            records: Match[];
                            next: string;
                          }>("matches", { number, after: next });
                          setExtra({
                            records: [
                              ...(extra?.records ?? []),
                              ...more.records,
                            ],
                            next: more.next,
                          });
                        })
                      }
                    >
                      Load more equipment
                    </Button>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
      {confirm && (
        <Dialog
          title="Sequester devices and open a campaign?"
          detail={
            campaign
              ? "Resume the pending Assets writes and Jira tasks."
              : `${exact} exact match${exact === 1 ? "" : "es"} will be placed on hold in Assets. Sequester will open a Jira campaign and create department tasks.`
          }
          action="Confirm equipment hold"
          busy={action.busy}
          onClose={() => setConfirm(false)}
          submit={() =>
            void action.run(async () => {
              await request("open", {
                number,
                confirmed: true,
                includeProbable,
              });
              setConfirm(false);
              setSelected("campaign");
              setFeedback(
                "Campaign queued. Progress appears here as each step completes.",
              );
              refresh();
            })
          }
        >
          {confirmed > 0 && (
            <label className="check">
              <input
                type="checkbox"
                checked={includeProbable}
                onChange={(event) => setIncludeProbable(event.target.checked)}
              />
              Include probable matches confirmed by a reviewer
            </label>
          )}
          {action.error && <Notice kind="danger">{action.error}</Notice>}
        </Dialog>
      )}
    </>
  );
}
