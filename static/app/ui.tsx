import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import Button from "@atlaskit/button/new";
import { observe, request } from "./api";
import type { Classification, Coverage, Tier } from "../../src/shared/domain";

export { Button };
export const message = (error: unknown) =>
  error instanceof Error ? error.message : "Try again in a moment.";
export const day = (value?: string) =>
  value
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(value))
    : "—";
export const moment = (value?: string) =>
  value
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : "—";

export function Flag({
  kind = "info",
  children,
}: {
  kind?: string;
  children: ReactNode;
}) {
  return <span className={"flag flag-" + kind}>{children}</span>;
}
export const ClassFlag = ({ value }: { value: Classification }) => (
  <Flag
    kind={
      value === "Class I" ? "danger" : value === "Class II" ? "warning" : "info"
    }
  >
    {value}
  </Flag>
);
const names = {
  full: "Full reading",
  partial: "Needs review",
  unparsed: "Unread",
  exact: "Exact",
  probable: "Probable",
  possible: "Possible",
  excluded: "Outside rules",
};
export const ReadFlag = ({ value }: { value: Coverage | null }) => (
  <Flag
    kind={
      value === "full" ? "success" : value === "partial" ? "warning" : "neutral"
    }
  >
    {value ? names[value] : "Awaiting reading"}
  </Flag>
);
export const TierFlag = ({ value }: { value: Tier }) => (
  <Flag
    kind={
      value === "exact"
        ? "danger"
        : value === "probable"
          ? "warning"
          : value === "possible"
            ? "info"
            : "neutral"
    }
  >
    {names[value]}
  </Flag>
);
export const tierName = (value: Tier) => names[value];
export function Notice({
  children,
  kind = "neutral",
}: {
  children: ReactNode;
  kind?: string;
}) {
  return (
    <div
      className={"notice notice-" + kind}
      role={kind === "danger" ? "alert" : "status"}
    >
      {children}
    </div>
  );
}
export const Spinner = ({ label = "Loading…" }: { label?: string }) => (
  <div className="loading" role="status">
    <span aria-hidden="true" />
    {label}
  </div>
);

export function useData<T>(
  operation: string,
  params: Record<string, unknown> = {},
  live = false,
) {
  const key = JSON.stringify(params);
  const [state, setState] = useState<{
    data?: T;
    loading: boolean;
    error?: string;
  }>({ loading: true });
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const token = ++version.current;
    setState((old) => ({ ...old, loading: true, error: undefined }));
    try {
      const data = await request<T>(operation, JSON.parse(key));
      if (token === version.current) setState({ data, loading: false });
    } catch (error) {
      if (token === version.current)
        setState((old) => ({ ...old, loading: false, error: message(error) }));
    }
  }, [operation, key]);
  useEffect(() => {
    setState({ loading: true });
    void refresh();
    return () => {
      version.current++;
    };
  }, [refresh]);
  useEffect(() => {
    if (!live) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (active) void refresh();
      }, 300);
    };
    observe(reload)
      .then((stop) => {
        if (active) unsubscribe = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      unsubscribe?.();
    };
  }, [live, refresh]);
  return { ...state, refresh };
}

/**
 * Repeats a read while a background job is running. Finished jobs also announce
 * themselves, so a long wait slows down and a hidden tab stops asking.
 */
export function usePolling(active: boolean, refresh: () => void) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!active) return;
    let delay = 4000;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => {
        if (!document.hidden) latest.current();
        delay = Math.min(delay * 1.3, 60_000);
        next();
      }, delay);
    };
    next();
    return () => clearTimeout(timer);
  }, [active]);
}

export function elapsed(minutes: number) {
  if (minutes < 120) return minutes + " min";
  if (minutes < 2880) return (minutes / 60).toFixed(1) + " h";
  return (minutes / 1440).toFixed(1) + " days";
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const run = async (action: () => Promise<unknown>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      setError(message(error));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function Dialog({
  title,
  detail,
  action,
  children,
  onClose,
  submit,
  busy = false,
}: {
  title: string;
  detail: string;
  action: string;
  children?: ReactNode;
  onClose: () => void;
  submit: () => void;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id="dialog-title">{title}</h2>
      <p>{detail}</p>
      {children}
      <div className="actions">
        <Button onClick={onClose} isDisabled={busy}>
          Cancel
        </Button>
        <Button appearance="danger" onClick={submit} isLoading={busy}>
          {action}
        </Button>
      </div>
    </dialog>
  );
}

export function Wordmark() {
  return (
    <div className="wordmark">
      <span className="brand-symbol" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none">
          <path
            d="M7 5H4v14h3m10-14h3v14h-3M7 12h3l1.5-4L14 16l1.5-4H18"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="square"
          />
        </svg>
      </span>
      <span>Sequester</span>
    </div>
  );
}
