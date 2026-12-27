import type { ScreenProps } from "../App";
import type { CallSummary } from "../api";
import { dayLabel, duration, ending, isRefused, shopTime, timeOf } from "../format";
import { Loading, useData } from "../ui";

const lengthOf = (call: CallSummary) => (call.endedAt === null ? 0 : call.endedAt - call.startedAt);

export function Usage({ base, config }: ScreenProps) {
  const { data, error } = useData<CallSummary[]>(`${base}/calls`);
  const when = (epoch: number) => {
    const at = shopTime(epoch, config.timeZone);
    return `${dayLabel(at.slice(0, 10))} ${timeOf(at)}`;
  };
  if (!data) return <Loading error={error} />;

  const today = shopTime(Date.now(), config.timeZone).slice(0, 10);
  const people = new Map<string, CallSummary[]>();
  for (const call of data) {
    const who = nameOf(call);
    people.set(who, [...(people.get(who) ?? []), call]);
  }

  return (
    <>
      <h1>利用ログ</h1>
      <p className="quiet">
        通話ページは、Google でログインした人だけが使えます。1 人 1 日 {config.maxCallsPerAccount} 回、店全体で 1 日 {config.maxCallsPerDay} 回までです。管理者は 1 人あたりの上限を受けません。上限は<a href="#settings">設定</a>で変えられます。
      </p>
      {data.length === 0 ? (
        <p className="empty">まだ使われていません。</p>
      ) : (
        <>
          <section>
            <h2>使った人</h2>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>アカウント</th>
                    <th className="number">今日</th>
                    <th className="number">合計</th>
                    <th className="number">断った回数</th>
                    <th className="number">通話時間</th>
                    <th>最後に使った日時</th>
                  </tr>
                </thead>
                <tbody>
                  {[...people].map(([who, calls]) => {
                    const served = calls.filter((c) => !isRefused(c));
                    return (
                      <tr key={who}>
                        <td>{who}</td>
                        <td className="number">
                          {served.filter((c) => shopTime(c.startedAt, config.timeZone).startsWith(today)).length}回
                        </td>
                        <td className="number">{served.length}回</td>
                        <td className="number">{calls.length - served.length}回</td>
                        <td className="number">{Math.ceil(calls.reduce((sum, c) => sum + lengthOf(c), 0) / 60_000)}分</td>
                        <td>{when(calls[0]!.startedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          <section>
            <h2>使った記録</h2>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>日時</th>
                    <th>アカウント</th>
                    <th className="number">長さ</th>
                    <th>終わり方</th>
                    <th>内容</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((call) => (
                    <tr key={call.callId}>
                      <td>{when(call.startedAt)}</td>
                      <td>{nameOf(call)}</td>
                      <td className="number">{duration(call)}</td>
                      <td>{ending(call)}</td>
                      <td>{!isRefused(call) && <a href={`#calls/${call.callId}`}>通話を読む</a>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="quiet">新しい順に 200 件までの記録から出しています。上限で断った通話も入ります。</p>
          </section>
        </>
      )}
    </>
  );
}

const nameOf = (call: CallSummary) => call.account ?? "ログインなし";
