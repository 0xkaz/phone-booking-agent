import type { ShopConfig } from "../src/booking/config";
import type { CalendarStatus } from "../src/calendar/status";
import type { Block, Booking, NewBlock, Opening } from "../src/booking/types";
import type { CallEntry, CallRecord, Message } from "../src/call/records";

export type { Block, Booking, CallEntry, CallRecord, Message, NewBlock, Opening, ShopConfig };

export interface Me {
  email: string;
  shops: { id: string; name: string; callPath: string }[];
}
export interface Day {
  bookings: Booking[];
  blocks: Block[];
}
export type CallSummary = CallRecord & { bookings: Booking[]; messages: Message[] };
export type CallDetail = CallSummary & { entries: CallEntry[] };

/** null: no Google account is connected. */
export type CalendarState = (CalendarStatus & { calendars: { id: string; name: string }[] }) | null;

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly detail?: string,
  ) {
    super(CONFIG_PROBLEMS.find(([part]) => detail?.includes(part))?.[1] ?? MESSAGES[code] ?? "うまくいきませんでした。もう一度お試しください。");
  }
}

/** By a part of the detail that comes with invalid_config. */
const CONFIG_PROBLEMS = [
  ["question", "質問と答えの、空いている欄を埋めてください。"],
  ["name is empty", "店の名前を入れてください。"],
  ["no name", "名前のない担当者かメニューがあります。"],
  ["invalid period", "終わりが始まりより早い時間帯があります。"],
  ["maxCallMinutes", "1 通話の長さの上限は、1〜60 分にしてください。"],
  ["holdMinutes", "枠を押さえる時間は、1 分以上にしてください。"],
  ["too long", "文章が長すぎます。質問と答えを短くしてください。"],
] as const;

const MESSAGES: Record<string, string> = {
  signed_out: "ログインの期限が切れました。ログインし直してください。",
  invalid_config: "設定に足りない所か、合わない所があります。",
  invalid_input: "日付か時刻が正しくありません。",
  invalid_name: "名前は、ひらがなかカタカナの読みで入れてください。",
  invalid_phone: "電話番号の桁数が合いません。",
  unknown_staff: "その担当者は、このメニューを受け持っていません。",
  too_soon: "もう過ぎた時刻です。",
  closed_day: "その日は休みです。",
  outside_hours: "営業時間に収まりません。施術の終わりまで営業時間に入る時刻を選んでください。",
  staff_off: "その時間は、担当できる人の勤務時間の外です。",
  too_far_ahead: "まだ予約を受け付けていない日です。",
  slot_unavailable: "その時間は、ほかの予約か、閉じた時間と重なります。",
  booking_started: "終わった予約は変えられません。",
  booking_cancelled: "この予約は、もう取り消されています。",
  push_failed: "通知を送れませんでした。もう一度お試しください。",
  network: "通信できませんでした。接続を確かめてください。",
};

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network");
  }
  if (!response.ok) {
    const problem = (await response.json().catch(() => ({}))) as { error?: string; detail?: string };
    throw new ApiError(problem.error ?? "unknown", problem.detail);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
