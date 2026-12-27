import { env } from "cloudflare:workers";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { addDays, toLocal, weekday } from "../src/booking/time";
import { sampleShop, hanako } from "./sample";

// These go through RPC on the real clock, so they book the Tuesday after next.
const today = toLocal(Date.now(), "Asia/Tokyo").slice(0, 10);
const tuesday = addDays(today, 7 + ((9 - weekday(today)) % 7));

it("gives a slot to only one of many simultaneous calls, per shop", async () => {
  const shop = env.SHOP.getByName("shop-a");
  await shop.configure({ ...sampleShop, closedDates: [] });
  const calls = Array.from({ length: 10 }, (_, i) =>
    shop.hold({ callId: `call-${i}`, menuId: "perm", startsAt: `${tuesday}T10:00` }),
  );
  const results = await Promise.all(calls);
  expect(results.filter((r) => r.ok)).toHaveLength(1);

  const other = env.SHOP.getByName("shop-b");
  await other.configure({ ...sampleShop, closedDates: [] });
  expect((await other.hold({ callId: "x", menuId: "perm", startsAt: `${tuesday}T10:00` })).ok).toBe(true);
});

it("keeps bookings when the object is restarted", async () => {
  const shop = env.SHOP.getByName("shop-c");
  await shop.configure({ ...sampleShop, closedDates: [] });
  const hold = await shop.hold({ callId: "x", menuId: "cut", startsAt: `${tuesday}T10:00` });
  if (!hold.ok) throw new Error(hold.error);
  await shop.confirm({ holdId: hold.value.holdId, ...hanako });
  await evictDurableObject(shop);
  expect(await shop.listBookings(tuesday, tuesday)).toMatchObject({ ok: true, value: [{ status: "confirmed" }] });
});

it("takes over settings added later, and keeps what the shop has changed", async () => {
  const shop = env.SHOP.getByName("shop-e");
  const { questions, ...older } = sampleShop;
  await runInDurableObject(shop, (_shop, { storage }) => {
    storage.sql.exec("INSERT INTO config (id, json) VALUES (1, ?)", JSON.stringify(older));
  });
  expect((await shop.getConfig())!.questions).toEqual([]);
  expect(await shop.open({ ...sampleShop, name: "Renamed" })).toMatchObject({ name: "Sample Salon", questions });
  await shop.configure({ ...sampleShop, questions: [] });
  expect((await shop.open(sampleShop)).questions).toEqual([]);
});

it("refuses to work before setup and reports config mistakes", async () => {
  const shop = env.SHOP.getByName("shop-d");
  expect(await shop.cancel("x")).toMatchObject({ error: "not_configured" });
  const menu = { id: "bad", name: "Bad", phases: [{ kind: "wait" as const, slots: 1 }] };
  expect(await shop.configure({ ...sampleShop, menus: [menu] })).toMatchObject({ error: "invalid_config" });
  expect(await shop.getConfig()).toBeNull();
});

