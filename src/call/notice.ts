import type { ShopConfig } from "../booking/config";
import { weekday } from "../booking/time";
import type { Notice } from "../push";
import type { CallChange } from "./tools";

const VERBS = { booked: "新しい予約", changed: "予約の変更", cancelled: "予約の取り消し" };

/** What to tell the shop about a finished call, or null if nothing came of it. */
export function noticeOf(config: ShopConfig, callId: string, changes: CallChange[]): Notice | null {
  if (changes.length === 0) return null;
  const lines = changes.map((change) => {
    if (change.kind === "message") return `折り返し：${change.summary}`;
    const { startsAt, menuName, staffName, name } = change.booking;
    const [date, time] = startsAt.split("T") as [string, string];
    const day = `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日（${"日月火水木金土"[weekday(date)]}）`;
    return `${VERBS[change.kind]}：${day}${time} ${menuName}、${name} 様、担当 ${staffName}`;
  });
  return { title: config.name, body: lines.join("\n").slice(0, 1000), hash: `#calls/${callId}` };
}
