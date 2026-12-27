import { REFUSALS } from "../src/call/records";
import type { CallRecord } from "./api";

const WEEKDAYS = "日月火水木金土";
export const SLOT = 30;

const utc = (date: string) => new Date(`${date}T00:00:00Z`);

/** "2027-01-12" to "1月12日（火）" */
export function dayLabel(date: string): string {
  const d = utc(date);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WEEKDAYS[d.getUTCDay()]}）`;
}

export const weekdayName = (weekday: number) => WEEKDAYS[weekday]!;
export const weekdayOf = (date: string) => utc(date).getUTCDay();
export const timeOf = (local: string) => local.slice(11);

export function addDays(date: string, days: number): string {
  return new Date(utc(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/** An instant on the shop's clock, as "YYYY-MM-DDTHH:mm". */
export function shopTime(epoch: number, timeZone: string): string {
  return new Date(epoch).toLocaleString("sv-SE", { timeZone }).replace(" ", "T").slice(0, 16);
}

export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export function duration(call: CallRecord): string {
  if (call.endedAt === null) return "通話中";
  const seconds = Math.round((call.endedAt - call.startedAt) / 1000);
  return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
}

/** Mobile numbers split the way they are read out. Other numbers have no fixed split. */
export const phoneLabel = (phone: string) => phone.replace(/^(0\d0)(\d{4})(\d{4})$/, "$1-$2-$3");

const ENDINGS: Record<string, string> = {
  completed: "AI が切った",
  caller_hung_up: "客が切った",
  time_limit: "時間の上限",
  failed: "つながらなかった",
  account_limit: "1 人の上限で断った",
  call_limit: "店全体の上限で断った",
};
/** Turned away at a limit, so it does not count as use. */
export const isRefused = (call: CallRecord) => (REFUSALS as readonly (string | null)[]).includes(call.endReason);
export const ending = (call: CallRecord) => (call.endReason ? (ENDINGS[call.endReason] ?? "終了") : "");
