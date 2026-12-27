import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError, api } from "./api";
import { SLOT, clock } from "./format";

/** The last data of every path, shown at once when a screen is opened again. */
const cache = new Map<string, unknown>();

async function load<T>(path: string): Promise<T> {
  const data = await api<T>(path);
  cache.set(path, data);
  return data;
}

/** Loads paths ahead of the screens that need them. */
export function prefetch(paths: string[]): void {
  for (const path of paths) if (!cache.has(path)) load(path).catch(() => {});
}

/** Loads a path, and again whenever the page comes back into view. Shows the last data while loading. */
export function useData<T>(path: string) {
  const [loaded, setLoaded] = useState<{ path: string; data?: T; error?: string }>({ path });
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    let current = true;
    load<T>(path).then(
      (data) => current && setLoaded({ path, data }),
      (error: ApiError) => {
        if (error.code === "signed_out") location.reload();
        else if (current) setLoaded({ path, error: error.message });
      },
    );
    return () => {
      current = false;
    };
  }, [path, round]);
  useEffect(() => {
    const refresh = () => document.visibilityState === "visible" && reload();
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [reload]);
  const fresh = loaded.path === path;
  return {
    data: (fresh ? loaded.data : undefined) ?? (cache.get(path) as T | undefined),
    error: fresh ? loaded.error : undefined,
    reload,
  };
}

/** Runs a change, and holds its progress and problem for display. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem("");
    try {
      await work();
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "うまくいきませんでした。");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}

export function Loading({ error }: { error?: string }) {
  return <p className={error ? "problem" : "quiet"}>{error ?? "読み込んでいます"}</p>;
}

export function Problem({ text }: { text: string }) {
  return text ? (
    <p className="problem" role="alert">
      {text}
    </p>
  ) : null;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function TimeSelect(props: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  from?: number;
  to?: number;
}) {
  const options = [];
  for (let m = props.from ?? 0; m <= (props.to ?? 1440); m += SLOT) options.push(clock(m));
  if (!options.includes(props.value)) options.push(props.value);
  return (
    <select aria-label={props.label} value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      {options.map((time) => (
        <option key={time}>{time}</option>
      ))}
    </select>
  );
}
