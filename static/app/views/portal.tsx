import { useState } from "react";
import { request } from "../api";
import { Button, Notice, Spinner, useAction, useData } from "../ui";

interface Status {
  state: "hold" | "review" | "unknown" | "clear";
  recalls: { number: string; classification: string }[];
}
export default function PortalPage() {
  const config = useData<{ enabled: boolean }>("portalConfig");
  const [tag, setTag] = useState("");
  const [status, setStatus] = useState<Status>();
  const action = useAction();
  if (config.error) return <Notice kind="danger">{config.error}</Notice>;
  if (config.loading) return <Spinner label="Loading equipment check…" />;
  if (!config.data?.enabled) return null;
  const recalls = status?.recalls
    .map(
      ({ number, classification }) =>
        number + (classification ? " (" + classification + ")" : ""),
    )
    .join(", ");
  return (
    <main className="compact">
      <h2>Check equipment recall status</h2>
      <p>Enter the asset tag printed on the equipment label.</p>
      <form
        className="input-action"
        onSubmit={(event) => {
          event.preventDefault();
          setStatus(undefined);
          void action.run(async () =>
            setStatus(await request<Status>("deviceStatus", { assetTag: tag })),
          );
        }}
      >
        <input
          value={tag}
          onChange={(event) => {
            setTag(event.target.value);
            setStatus(undefined);
          }}
          aria-label="Asset tag"
          placeholder="EQ-0001"
          required
        />
        <Button type="submit" appearance="primary" isLoading={action.busy}>
          Check device
        </Button>
      </form>
      {action.error && <Notice kind="danger">{action.error}</Notice>}
      {status?.state === "hold" && (
        <Notice kind="danger">
          <strong>Device on hold{recalls && " · " + recalls}.</strong> Contact
          clinical engineering immediately and follow your facility’s equipment
          hold procedure.
        </Notice>
      )}
      {status?.state === "review" && (
        <Notice kind="warning">
          <strong>Recall review required{recalls && " · " + recalls}.</strong>{" "}
          Ask clinical engineering to check this device.
        </Notice>
      )}
      {status?.state === "unknown" && (
        <Notice>
          Asset tag not found in the current register. Check the label or
          contact clinical engineering.
        </Notice>
      )}
      {status?.state === "clear" && (
        <Notice kind="success">
          No active recall evidence for this device in the current register.
        </Notice>
      )}
    </main>
  );
}
