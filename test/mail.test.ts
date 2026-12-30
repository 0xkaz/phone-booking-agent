import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, expect, it, vi } from "vitest";
import { addDays, toLocal, weekday } from "../src/booking/time";
import { CallLog } from "../src/call/log";
import type { Shop } from "../src/shop";
import { addShop, prepare } from "./database";
import { hanako, sampleShop, unwrap } from "./sample";

// Sample data: the people, addresses and bookings are made up.
const today = toLocal(Date.now(), "Asia/Tokyo").slice(0, 10);
const tuesday = addDays(today, 7 + ((9 - weekday(today)) % 7));
const at = (time: string) => `${tuesday}T${time}`;
const day = `${Number(tuesday.slice(5, 7))}月${Number(tuesday.slice(8))}日（火）`;
const TOKEN = "mail-token-0123456789";

type Sent = { from: { email: string; name: string }; to: string; subject: string; text: string };

/** Runs a test on a shop whose mails are caught, with one booking made by an account. */
function withMail(shopId: string, test: (shop: Shop, sent: Sent[], bookingId: string) => Promise<void>, send?: () => never) {
  return runInDurableObject(env.SHOP.getByName(shopId), async (shop: Shop, state) => {
    const sent: Sent[] = [];
    const caught = { send: send ?? (async (mail: Sent) => void sent.push(mail)) };
    Object.assign(shop, { env: Object.create(env, { EMAIL: { value: caught } }) });
    shop.open({ ...sampleShop, closedDates: [] });
    new CallLog(state.storage).start("call", "web", null, "hanako@example.com");
    const { holdId } = unwrap(shop.hold({ callId: "call", menuId: "cut", startsAt: at("11:00"), staffId: "aoki" }));
    const { bookingId } = unwrap(shop.confirm({ holdId, ...hanako }));
    await test(shop, sent, bookingId);
  });
}

beforeAll(async () => {
  await prepare();
  await addShop("mail-shop", TOKEN);
  await addShop("mail-failing", "failing-token-0123456789");
  await addShop("sample", "sample-token-0123456789");
});

it("mails the account that made a booking when the shop moves or cancels it", () =>
  withMail("mail-shop", async (shop, sent, bookingId) => {
    unwrap(await shop.change({ bookingId, startsAt: at("11:00") }));
    unwrap(await shop.change({ bookingId, startsAt: at("15:00") }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ to: "hanako@example.com", from: { name: "Sample Salon" } });
    expect(sent[0]!.subject).toBe(`【Sample Salon】予約が変わりました：${day}15:00`);
    expect(sent[0]!.text).toContain(`日時：${day}15:00〜16:00\nメニュー：Cut\n担当：Aoki`);
    expect(sent[0]!.text).toContain(`/c/${TOKEN}`);
    expect(sent[0]!.text).not.toContain("実在しない");
    expect(sent[0]!.text).not.toContain("0000");

    unwrap(shop.cancel(bookingId));
    unwrap(shop.cancel(bookingId));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.subject).toContain("予約が取り消されました");
  }));

it("says at the public shop that it is not real, and has nobody to write to for the shop's own bookings", () =>
  withMail("sample", async (shop, sent, bookingId) => {
    const own = unwrap(await shop.addBooking({ menuId: "cut", startsAt: at("14:00"), ...hanako }));
    unwrap(shop.cancel(own.bookingId));
    unwrap(shop.cancelForAccount("hanako@example.com", bookingId));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.text).toContain("/try\n");
    expect(sent[0]!.text).toContain("実在しない店");
  }));

it("keeps the change when the mail cannot be sent", () =>
  withMail(
    "mail-failing",
    async (shop, _sent, bookingId) => {
      expect(shop.cancel(bookingId)).toMatchObject({ ok: true, value: { status: "cancelled" } });
    },
    () => {
      throw new Error("refused");
    },
  ));
