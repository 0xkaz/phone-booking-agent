import { useState } from "react";
import type { ScreenProps } from "../App";
import type { CallDetail, CallSummary } from "../api";
import { dayLabel, duration, ending, isRefused, phoneLabel, shopTime, timeOf } from "../format";
import { Loading, useData } from "../ui";

/** Calls that never reached the AI, so there is nothing to read. */
const isEmpty = (call: CallSummary) =>
  isRefused(call) || (call.endReason === "failed" && call.interactionId === null);

export function Calls({ base, config, detail }: ScreenProps) {
  const { data, error } = useData<CallSummary[]>(`${base}/calls`);
  const [showEmpty, setShowEmpty] = useState(false);
  const empty = data?.filter(isEmpty).length ?? 0;
  const shown = data?.filter((call) => showEmpty || !isEmpty(call));
  return (
    <>
      <h1>通話の記録</h1>
      <div className={detail ? "split reading" : "split"}>
        <div className="split-list">
          {!shown ? (
            <Loading error={error} />
          ) : shown.length === 0 ? (
            <p className="empty">通話はまだありません。</p>
          ) : (
            <ul className="rows">
              {shown.map((call) => {
                const at = shopTime(call.startedAt, config.timeZone);
                return (
                  <li key={call.callId}>
                    <a
                      className="call"
                      href={`#calls/${call.callId}`}
                      aria-current={call.callId === detail ? "true" : undefined}
                    >
                      <strong>
                        {dayLabel(at.slice(0, 10))} {timeOf(at)}
                      </strong>
                      <span className="quiet">{[duration(call), ending(call)].filter(Boolean).join("・")}</span>
                      {call.bookings.map((b) => (
                        <span key={b.bookingId} className={b.status === "cancelled" ? "tag off" : "tag"}>
                          {b.status === "cancelled" ? "取り消し" : "予約"} {b.name} 様
                        </span>
                      ))}
                      {call.messages.map((m) => (
                        <span key={m.messageId} className="tag off">
                          折り返し{m.doneAt === null ? "" : "済み"} {m.name ? `${m.name} 様` : phoneLabel(m.phone)}
                        </span>
                      ))}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
          {empty > 0 && (
            <label className="check">
              <input type="checkbox" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} />
              つながらなかった通話も出す（{empty}件）
            </label>
          )}
        </div>
        {detail ? (
          <Transcript key={detail} path={`${base}/calls/${detail}`} timeZone={config.timeZone} />
        ) : (
          <p className="empty split-hint">通話を選ぶと、話した内容が出ます。</p>
        )}
      </div>
    </>
  );
}

function Transcript({ path, timeZone }: { path: string; timeZone: string }) {
  const { data, error } = useData<CallDetail>(path);
  return (
    <article className="transcript">
      <a className="back" href="#calls">
        ← 一覧に戻る
      </a>
      {!data ? (
        <Loading error={error} />
      ) : (
        <>
          {data.account && <p className="quiet">{data.account}</p>}
          {data.bookings.map((b) => (
            <p key={b.bookingId} className="result">
              <strong>{b.status === "cancelled" ? "取り消した予約" : "入った予約"}</strong>
              {dayLabel(b.startsAt.slice(0, 10))} {timeOf(b.startsAt)}〜{timeOf(b.endsAt)}、{b.menuName}、担当 {b.staffName}、
              {b.name} 様、{phoneLabel(b.phone)}
            </p>
          ))}
          {data.messages.map((m) => (
            <p key={m.messageId} className="result">
              <strong>折り返しの用件</strong>
              {m.summary} {m.name ? `${m.name} 様、` : ""}
              {phoneLabel(m.phone)}
            </p>
          ))}
          <ol>
            {data.entries
              .filter((e) => e.speaker !== "tool")
              .map((entry, i) => (
                <li key={i} className={entry.speaker}>
                  <span className="quiet">
                    {entry.speaker === "agent" ? "AI" : "客"} {timeOf(shopTime(entry.at, timeZone))}
                  </span>
                  <p>{entry.text}</p>
                </li>
              ))}
          </ol>
          {data.entries.length === 0 && <p className="empty">話した記録はありません。</p>}
        </>
      )}
    </article>
  );
}
