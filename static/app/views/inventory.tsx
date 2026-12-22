import { useState } from "react";
import type { Device } from "../../../src/shared/domain";
import type { JobStatus } from "../../../src/consumers/handler";
import type { InventoryPointer } from "../../../src/services/assets/inventory";
import { request } from "../api";
import {
  Button,
  Flag,
  moment,
  Notice,
  Spinner,
  useAction,
  useData,
  usePolling,
} from "../ui";

export default function InventoryPage() {
  const [after, setAfter] = useState("");
  const [queued, setQueued] = useState<string>();
  const state = useData<{
    pointer: InventoryPointer | null;
    devices: Device[];
    next: string;
    job?: JobStatus;
  }>("inventory", { after }, true);
  const action = useAction();
  const data = state.data;
  // The previous job's timestamp tells a finished sync from an older one.
  const finished =
    queued !== undefined &&
    data?.job?.at !== queued &&
    data?.job?.phase === "done";
  const running =
    (queued !== undefined && !finished && data?.job?.phase !== "error") ||
    data?.job?.phase === "working";
  usePolling(running, () => void state.refresh());
  return (
    <>
      <header className="page-head">
        <div>
          <div className="section-label">Clinical engineering</div>
          <h1>Equipment index</h1>
          <p>
            {data?.pointer
              ? data.pointer.count.toLocaleString() +
                " devices · Synced " +
                moment(data.pointer.at)
              : "A read-only view of the JSM Assets equipment register."}
          </p>
        </div>
        <div className="actions">
          <Button onClick={() => void state.refresh()}>Refresh</Button>
          <Button
            appearance="primary"
            isLoading={action.busy}
            onClick={() =>
              void action.run(async () => {
                await request("sync");
                setQueued(data?.job?.at ?? "");
                void state.refresh();
              })
            }
          >
            Sync now
          </Button>
        </div>
      </header>
      {action.error && <Notice kind="danger">{action.error}</Notice>}
      {state.error && <Notice kind="danger">{state.error}</Notice>}
      {(running || finished) && (
        <Notice>
          {finished ? "Equipment sync complete." : "Reading Assets equipment."}
        </Notice>
      )}
      {data?.job?.phase === "error" && (
        <Notice kind="danger">{data.job.message}</Notice>
      )}
      {state.loading && !data ? (
        <Spinner label="Loading equipment…" />
      ) : (
        data && (
          <>
            {!data.devices.length ? (
              <Notice>
                No equipment has been indexed. Create the equipment schema and
                sync from setup.
              </Notice>
            ) : (
              <section className="panel">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Asset tag and model</th>
                        <th>Serial</th>
                        <th>Lot</th>
                        <th>Department</th>
                        <th>Recall status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.devices.map((device) => (
                        <tr key={device.id}>
                          <td>
                            <strong className="mono">{device.assetTag}</strong>
                            <small>{device.model || "Model unavailable"}</small>
                          </td>
                          <td className="mono">{device.serial || "—"}</td>
                          <td className="mono">{device.lot || "—"}</td>
                          <td>
                            {device.department}
                            <small>{device.location}</small>
                          </td>
                          <td>
                            <Flag
                              kind={
                                device.status === "Sequestered"
                                  ? "danger"
                                  : "neutral"
                              }
                            >
                              {device.status}
                            </Flag>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {(after || data.next) && (
                  <div className="pager">
                    {after && (
                      <Button onClick={() => setAfter("")}>First page</Button>
                    )}
                    {data.next && (
                      <Button onClick={() => setAfter(data.next)}>
                        Next page
                      </Button>
                    )}
                  </div>
                )}
              </section>
            )}
          </>
        )
      )}
    </>
  );
}
