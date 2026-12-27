import { useEffect, useState } from "react";
import type { ScreenProps } from "./App";
import { api, type ShopConfig } from "./api";
import { Problem, useAction } from "./ui";

/** An edited copy of the shop's settings that is saved as a whole. */
export function useDraft({ base, config, reloadConfig }: ScreenProps) {
  const [value, setValue] = useState(config);
  const [saved, setSaved] = useState(false);
  const { busy, problem, run } = useAction();
  const changed = JSON.stringify(value) !== JSON.stringify(config);

  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    // Tabs only change the hash, which does not unload the page.
    const ask = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a[href^="#"]');
      if (link && !confirm("保存していない変更があります。保存せずに移りますか。")) event.preventDefault();
    };
    addEventListener("beforeunload", warn);
    document.addEventListener("click", ask, true);
    return () => {
      removeEventListener("beforeunload", warn);
      document.removeEventListener("click", ask, true);
    };
  }, [changed]);

  return {
    value,
    changed,
    saved: saved && !changed,
    busy,
    problem,
    set(part: Partial<ShopConfig>) {
      setSaved(false);
      setValue((old) => ({ ...old, ...part }));
    },
    reset: () => setValue(config),
    save: () =>
      run(() => api(`${base}/config`, "PUT", value)).then((ok) => {
        setSaved(ok);
        if (ok) reloadConfig();
      }),
  };
}

export type Draft = ReturnType<typeof useDraft>;

export function SaveBar({ draft }: { draft: Draft }) {
  return (
    <div className="save" data-active={draft.changed || undefined}>
      <Problem text={draft.problem} />
      <span role="status">{draft.saved ? "保存しました。次の通話から使われます。" : ""}</span>
      {draft.changed && (
        <>
          <button type="button" onClick={draft.reset} disabled={draft.busy}>
            元に戻す
          </button>
          <button type="button" className="primary" onClick={draft.save} disabled={draft.busy}>
            保存する
          </button>
        </>
      )}
    </div>
  );
}
