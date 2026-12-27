import type { ScreenProps } from "../App";
import { api, type Message } from "../api";
import { dayLabel, phoneLabel, shopTime, timeOf } from "../format";
import { Loading, Problem, useAction, useData } from "../ui";

export function Messages(props: ScreenProps) {
  return (
    <>
      <h1>折り返し</h1>
      <p className="quiet">AI が答えられなかった用件です。電話をかけ直したら「済みにする」を押してください。</p>
      <MessageList {...props} />
    </>
  );
}

export function MessageList({ base, config, openOnly = false }: ScreenProps & { openOnly?: boolean }) {
  const { data, error, reload } = useData<Message[]>(`${base}/messages`);
  const { busy, problem, run } = useAction();
  if (!data) return <Loading error={error} />;
  const shown = openOnly ? data.filter((m) => m.doneAt === null) : data;
  if (shown.length === 0) return <p className="empty">折り返す電話はありません。</p>;

  const mark = (message: Message, done: boolean) =>
    run(() => api(`${base}/messages/${message.messageId}`, "PATCH", { done })).then((ok) => ok && reload());

  return (
    <>
      <Problem text={problem} />
      <ul className="rows">
        {shown.map((m) => {
          const at = shopTime(m.createdAt, config.timeZone);
          return (
            <li key={m.messageId} className={m.doneAt === null ? "message" : "message done"}>
              <div>
                <p className="message-text">{m.summary}</p>
                <p className="quiet">
                  {m.name ?? "名前なし"}・<a href={`tel:${m.phone}`}>{phoneLabel(m.phone)}</a>・{dayLabel(at.slice(0, 10))}
                  {timeOf(at)}・<a href={`#calls/${m.callId}`}>通話を読む</a>
                </p>
              </div>
              <button type="button" disabled={busy} onClick={() => mark(m, m.doneAt === null)}>
                {m.doneAt === null ? "済みにする" : "戻す"}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
