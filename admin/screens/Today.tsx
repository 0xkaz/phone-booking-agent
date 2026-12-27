import type { ScreenProps } from "../App";
import type { Day } from "../api";
import { dayLabel, phoneLabel, shopTime, timeOf } from "../format";
import { Notifications } from "../Notifications";
import { Loading, useData } from "../ui";
import { MessageList } from "./Messages";

export function Today(props: ScreenProps) {
  const { base, config } = props;
  const today = shopTime(Date.now(), config.timeZone).slice(0, 10);
  const { data, error } = useData<Day>(`${base}/day?date=${today}`);
  return (
    <>
      <h1>{dayLabel(today)}</h1>
      <Notifications hint />
      <section>
        <h2>折り返す電話</h2>
        <MessageList {...props} openOnly />
      </section>
      <section>
        <h2>今日の予約{data && data.bookings.length > 0 ? `　${data.bookings.length}件` : ""}</h2>
        {!data ? (
          <Loading error={error} />
        ) : data.bookings.length === 0 ? (
          <p className="empty">今日の予約はありません。</p>
        ) : (
          <ul className="rows">
            {data.bookings.map((b) => (
              <li key={b.bookingId} className="visit">
                <time>
                  {timeOf(b.startsAt)}
                  <span className="quiet">〜{timeOf(b.endsAt)}</span>
                </time>
                <div>
                  <strong>{b.name} 様</strong>
                  <p className="quiet">
                    {b.menuName}・担当 {b.staffName}
                    {b.staffRequested ? "（指名）" : ""}
                  </p>
                </div>
                <a href={`tel:${b.phone}`}>{phoneLabel(b.phone)}</a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
