import type { ShopConfig } from "./booking/config";
import { toLocal, weekday } from "./booking/time";
import type { Booking } from "./booking/types";

export interface BookingMail {
  to: string;
  kind: "booked" | "changed" | "cancelled";
  booking: Booking;
}

const HEADLINES = { booked: "予約が入りました", changed: "予約が変わりました", cancelled: "予約が取り消されました" };

/** Tells customers about their bookings, at the address they signed in with. A booking stands whether or not its mail arrives. */
export async function mailCustomers(mails: BookingMail[], shopId: string, config: ShopConfig, env: Env): Promise<void> {
  const now = toLocal(Date.now(), config.timeZone);
  const upcoming = mails.filter(({ booking }) => booking.startsAt > now);
  if (upcoming.length === 0) return;
  try {
    const trial = shopId === env.PUBLIC_SHOP;
    const token = await env.DB.prepare("SELECT call_token FROM shops WHERE id = ?").bind(shopId).first<string>("call_token");
    const page = `${env.PUBLIC_URL}${trial ? "/try" : `/c/${token}`}`;
    for (const mail of upcoming) {
      await env.EMAIL.send({
        from: { email: `no-reply@${env.MAIL_DOMAIN}`, name: config.name },
        to: mail.to,
        ...contentOf(mail, config.name, page, trial),
      });
    }
  } catch (error) {
    console.error("could not send a mail about a booking", error);
  }
}

/** Kept free of advertising, so that it stays a notice about a booking. */
export function contentOf({ kind, booking }: BookingMail, shop: string, page: string, trial: boolean) {
  const [date, time] = booking.startsAt.split("T") as [string, string];
  const day = `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日（${"日月火水木金土"[weekday(date)]}）`;
  const lines = [
    `${shop}の${HEADLINES[kind]}。`,
    "",
    `日時：${day}${time}〜${booking.endsAt.slice(11)}`,
    `メニュー：${booking.menuName}`,
    `担当：${booking.staffName}`,
    `名前：${booking.name} 様`,
    "",
    ...(kind === "cancelled" ? ["もう一度予約するとき"] : ["予約の確認と取り消し"]),
    page,
    "",
    ...(trial ? ["この店は、試すための実在しない店です。実際のサービスは受けられません。", ""] : []),
    "このメールは送信専用です。返信しても届きません。",
  ];
  return { subject: `【${shop}】${HEADLINES[kind]}：${day}${time}`, text: lines.join("\n") };
}
