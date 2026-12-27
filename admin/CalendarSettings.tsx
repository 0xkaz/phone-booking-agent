import { useState } from "react";
import { api, type CalendarState, type ShopConfig } from "./api";
import { dayLabel, shopTime, timeOf } from "./format";
import { Field, Loading, Problem, useAction, useData } from "./ui";

const CONNECT_PROBLEMS: Record<string, string> = {
  not_granted: "カレンダーの許可にチェックが入っていませんでした。もう一度つなぎ、2 つとも許可してください。",
  failed: "カレンダーをつなげませんでした。もう一度お試しください。",
};
const SYNC_PROBLEMS = {
  access_lost: "Google の許可が切れています。もう一度つないでください。",
  failed: "Google と同期できませんでした。5 分ごとに自動でやり直します。",
};

/** Connects a Google account and chooses each staff member's calendar. Changes apply at once. */
export function CalendarSettings({ base, config }: { base: string; config: ShopConfig }) {
  const { data, error, reload } = useData<{ state: CalendarState }>(`${base}/calendar`);
  const [connectProblem] = useState(() => CONNECT_PROBLEMS[new URLSearchParams(location.search).get("calendar") ?? ""]);
  const { busy, problem, run } = useAction();
  if (!data) return <Loading error={error} />;
  const { state } = data;

  const connect = (
    <a className="button" href={`${base}/calendar/connect`}>
      {state ? "つなぎ直す" : "Google カレンダーをつなぐ"}
    </a>
  );
  if (!state) {
    return (
      <div className="calendar">
        <p>電話で入った予約を、担当者のカレンダーに書きます。カレンダーに入っている予定の時間には、予約を受けません。</p>
        <Problem text={connectProblem ?? ""} />
        {connect}
      </div>
    );
  }

  const { links, calendars, syncedAt } = state;
  const act = (work: () => Promise<unknown>) => run(work).then(reload);
  const link = (staffId: string, calendarId: string) =>
    act(() => api(`${base}/calendar`, "PUT", { links: { ...links, [staffId]: calendarId } }));
  const disconnect = () => {
    if (confirm("カレンダーとの同期をやめますか。書き込んだ予約は、カレンダーに残ります。")) {
      void act(() => api(`${base}/calendar`, "DELETE"));
    }
  };
  const synced = syncedAt === null ? null : shopTime(syncedAt, config.timeZone);

  return (
    <div className="calendar">
      <p>
        {state.email} とつながっています。
        {synced && (
          <span className="quiet">
            {" "}
            最後の同期：{dayLabel(synced.slice(0, 10))} {timeOf(synced)}
          </span>
        )}
      </p>
      <Problem text={problem || (state.problem ? SYNC_PROBLEMS[state.problem] : "")} />
      <div className="grid">
        {config.staff.map((person) => (
          <Field key={person.id} label={`${person.name}のカレンダー`}>
            <select
              value={links[person.id] ?? ""}
              disabled={busy}
              onChange={(e) => link(person.id, e.target.value)}
            >
              <option value="">同期しない</option>
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </div>
      <p className="quiet">
        終日の予定は、Google カレンダーで「予定あり」にすると、その日の予約を止めます。「予定なし」の予定は読みません。予約の変更は、この管理画面でしてください。
      </p>
      <div className="inline">
        <button type="button" disabled={busy} onClick={() => act(() => api(`${base}/calendar/sync`, "POST", {}))}>
          今すぐ同期
        </button>
        {connect}
        <button type="button" className="link danger" disabled={busy} onClick={disconnect}>
          同期をやめる
        </button>
      </div>
    </div>
  );
}
