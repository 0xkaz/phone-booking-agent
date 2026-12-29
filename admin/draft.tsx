import { useEffect, useState } from "react";
import type { ScreenProps } from "./App";
import { api, type Booking, type ShopConfig } from "./api";
import { dayLabel, phoneLabel, timeOf } from "./format";
import { Problem, useAction } from "./ui";

/** An edited copy of the shop's settings that is saved as a whole. */
export function useDraft({ base, config, reloadConfig }: ScreenProps) {
  const [value, setValue] = useState(config);
  const [saved, setSaved] = useState(false);
  /** Bookings the new settings would leave without a place, which the person has to know about before saving. */
  const [stranded, setStranded] = useState<Booking[]>([]);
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

  const store = async () => {
    await api(`${base}/config`, "PUT", value);
    setStranded([]);
    setSaved(true);
    reloadConfig();
  };

  return {
    value,
    changed,
    saved: saved && !changed,
    busy,
    problem,
    stranded,
    set(part: Partial<ShopConfig>) {
      setSaved(false);
      setStranded([]);
      setValue((old) => ({ ...old, ...part }));
    },
    reset() {
      setStranded([]);
      setValue(config);
    },
    save: () =>
      run(async () => {
        const affected = await api<Booking[]>(`${base}/stranded`, "POST", value);
        if (affected.length > 0) setStranded(affected);
        else await store();
      }),
    saveAnyway: () => run(store),
  };
}

export type Draft = ReturnType<typeof useDraft>;

export function SaveBar({ draft }: { draft: Draft }) {
  return (
    <div className="save" data-active={draft.changed || undefined}>
      {draft.stranded.length > 0 && (
        <div className="stranded" role="alert">
          <p>
            <strong>この設定にすると、{draft.stranded.length} 件の予約が、休みの日か勤務時間の外になるか、担当者のいない予約になります。</strong>
            保存しても予約は残ります。客に連絡して、予約表で変えてください。
          </p>
          <ul>
            {draft.stranded.map((b) => (
              <li key={b.bookingId}>
                {dayLabel(b.startsAt.slice(0, 10))}
                {timeOf(b.startsAt)} {b.name} 様、{b.menuName}、担当 {b.staffName}、<a href={`tel:${b.phone}`}>{phoneLabel(b.phone)}</a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Problem text={draft.problem} />
      <span role="status">{draft.saved ? "保存しました。次の通話から使われます。" : ""}</span>
      {draft.changed && (
        <>
          <button type="button" onClick={draft.reset} disabled={draft.busy}>
            元に戻す
          </button>
          <button
            type="button"
            className="primary"
            onClick={draft.stranded.length > 0 ? draft.saveAnyway : draft.save}
            disabled={draft.busy}
          >
            {draft.stranded.length > 0 ? "予約を残して保存する" : "保存する"}
          </button>
        </>
      )}
    </div>
  );
}
