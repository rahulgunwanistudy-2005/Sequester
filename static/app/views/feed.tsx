import { useState } from "react";
import type { Classification, Coverage } from "../../../src/shared/domain";
import type { InventoryPointer } from "../../../src/services/assets/inventory";
import type { JobStatus } from "../../../src/consumers/handler";
import { request } from "../api";
import {
  Button,
  ClassFlag,
  day,
  moment,
  Notice,
  ReadFlag,
  Spinner,
  useAction,
  useData,
} from "../ui";

interface Row {
  number: string;
  classification: Classification;
  firm: string;
  product: string;
  status: string;
  reportDate: string;
  coverage: Coverage | null;
  matched: boolean;
  exact: number;
  probable: number;
  possible: number;
}
interface Feed {
  records: Row[];
  next: string;
  poll?: { at: string };
  job?: JobStatus;
  inventory?: InventoryPointer;
}

export function FeedPage({
  open,
  setup,
}: {
  open: (number: string) => void;
  setup: () => void;
}) {
  const [number, setNumber] = useState("");
  const [severity, setSeverity] = useState("");
  const [coverage, setCoverage] = useState("");
  const [exposure, setExposure] = useState("");
  const [status, setStatus] = useState("");
  const [before, setBefore] = useState("");
  const result = useData<Feed>(
    "feed",
    {
      classification: severity || undefined,
      coverage: coverage || undefined,
      exposure: exposure ? exposure === "yes" : undefined,
      status: status || undefined,
      before: before || undefined,
    },
    true,
  );
  const doLookup = useAction();
  const feed = result.data;
  const records = feed?.records ?? [];
  const hasExposure = (row: Row) =>
    Number(row.exact) + Number(row.probable) + Number(row.possible) > 0;
  function change(set: (value: string) => void, value: string) {
    set(value);
    setBefore("");
  }
  return (
    <>
      <header className="page-head">
        <div>
          <div className="section-label">Clinical engineering</div>
          <h1>Recall register</h1>
          <p>Review FDA notices against your hospital’s equipment.</p>
        </div>
        <div className="feed-source">
          <span className="health-dot" />
          <div>
            <strong>FDA device enforcement</strong>
            <small>
              {feed?.poll
                ? "Last checked " + moment(feed.poll.at)
                : "Waiting for first update"}
            </small>
          </div>
        </div>
      </header>
      <div className="feed-workspace">
        <section className="panel register" aria-label="FDA recalls">
          <form
            className="lookup"
            onSubmit={(event) => {
              event.preventDefault();
              void doLookup.run(async () => {
                const data = await request<{ number: string }>("lookup", {
                  number,
                });
                open(data.number);
              });
            }}
          >
            <div>
              <label htmlFor="recall-number">
                Look up any FDA recall number
              </label>
              <p>Retrieve and read a notice directly from openFDA.</p>
            </div>
            <div className="input-action">
              <input
                id="recall-number"
                placeholder="Z-0583-2027"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
                required
              />
              <Button
                appearance="primary"
                type="submit"
                isLoading={doLookup.busy}
              >
                Look up recall
              </Button>
            </div>
          </form>
          {doLookup.error && <Notice kind="danger">{doLookup.error}</Notice>}
          <div className="filterbar">
            <label>
              Class
              <select
                value={severity}
                onChange={(e) => change(setSeverity, e.target.value)}
              >
                <option value="">All classes</option>
                {["I", "II", "III"].map((type) => (
                  <option key={type}>Class {type}</option>
                ))}
              </select>
            </label>
            <label>
              Exposure
              <select
                value={exposure}
                onChange={(e) => change(setExposure, e.target.value)}
              >
                <option value="">All notices</option>
                <option value="yes">Has exposure</option>
                <option value="no">No matches</option>
              </select>
            </label>
            <label>
              Reading
              <select
                value={coverage}
                onChange={(e) => change(setCoverage, e.target.value)}
              >
                <option value="">All readings</option>
                <option value="full">Full</option>
                <option value="partial">Needs review</option>
                <option value="unparsed">Unread</option>
              </select>
            </label>
            <label>
              FDA status
              <select
                value={status}
                onChange={(e) => change(setStatus, e.target.value)}
              >
                <option value="">All statuses</option>
                <option>Ongoing</option>
                <option>Terminated</option>
                <option>Completed</option>
              </select>
            </label>
          </div>
          {result.error && (
            <Notice kind="danger">
              {result.error}{" "}
              <Button onClick={() => void result.refresh()}>Retry</Button>
            </Notice>
          )}
          {feed?.job?.phase === "error" && (
            <Notice kind="warning">
              {feed.job.message}{" "}
              {feed.poll && <>Cached from {moment(feed.poll.at)}.</>}
            </Notice>
          )}
          {result.loading && !feed ? (
            <Spinner label="Loading FDA notices…" />
          ) : null}
          {feed && !records.length ? (
            <Notice>
              {severity || status || coverage || exposure
                ? "No notices match these filters."
                : "No FDA notices in the register yet. Look up a recall or start an FDA poll from setup."}
            </Notice>
          ) : null}
          {records.length > 0 && (
            <div className="table-wrap">
              <table className="recall-table">
                <thead>
                  <tr>
                    <th>Recall and product</th>
                    <th>Reported</th>
                    <th>Reading</th>
                    <th>Equipment exposure</th>
                    <th>
                      <span className="sr-only">Open</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((row) => (
                    <tr key={row.number}>
                      <td>
                        <div className="recall-meta">
                          <button
                            className="text-button mono"
                            onClick={() => open(row.number)}
                          >
                            {row.number}
                          </button>
                          <ClassFlag value={row.classification} />
                        </div>
                        <strong>{row.firm}</strong>
                        <small title={row.product}>{row.product}</small>
                      </td>
                      <td className="date-cell">{day(row.reportDate)}</td>
                      <td>
                        <ReadFlag value={row.coverage} />
                      </td>
                      <td>
                        {!feed?.inventory?.count ? (
                          <span className="muted">Inventory needed</span>
                        ) : row.matched ? (
                          hasExposure(row) ? (
                            <div className="counts">
                              {(["exact", "probable", "possible"] as const)
                                .filter((tier) => Number(row[tier]) > 0)
                                .map((tier) => (
                                  <span key={tier}>
                                    <i className={"mark " + tier} />
                                    {row[tier]} {tier}
                                  </span>
                                ))}
                            </div>
                          ) : (
                            <span className="muted">No devices matched</span>
                          )
                        ) : (
                          <span className="muted">Match pending</span>
                        )}
                      </td>
                      <td>
                        <button
                          className="arrow-button"
                          onClick={() => open(row.number)}
                          aria-label={"Open " + row.number}
                        >
                          ›
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(before || feed?.next) && (
            <div className="pager">
              {before && (
                <Button onClick={() => setBefore("")}>Latest notices</Button>
              )}
              {feed?.next && (
                <Button onClick={() => setBefore(feed.next)}>
                  Older notices
                </Button>
              )}
            </div>
          )}
        </section>
        <aside className="sidebar" aria-label="Register context">
          <div className="panel side-panel">
            <h2>Equipment index</h2>
            <span className="metric">
              {feed?.inventory?.count?.toLocaleString() ?? "—"}
            </span>
            <p>{feed?.inventory ? "Devices indexed" : "Sync required"}</p>
            <div className="detail-line">
              <span>Last sync</span>
              <strong>
                {feed?.inventory ? moment(feed.inventory.at) : "Pending"}
              </strong>
            </div>
            <button className="text-button" onClick={setup}>
              Equipment and setup
            </button>
          </div>
          <div className="panel side-panel">
            <h2>Evidence tiers</h2>
            <dl className="evidence-key">
              <div>
                <dt>
                  <i className="mark exact" /> Exact
                </dt>
                <dd>Identity and recall scope match.</dd>
              </div>
              <div>
                <dt>
                  <i className="mark probable" /> Probable
                </dt>
                <dd>Review missing or ambiguous evidence.</dd>
              </div>
              <div>
                <dt>
                  <i className="mark possible" /> Possible
                </dt>
                <dd>Manufacturer and product family only.</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>
    </>
  );
}
