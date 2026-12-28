import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { BookingEngine } from "../src/booking/engine";
import { CalendarSync } from "../src/calendar/sync";
import { prepare } from "./database";
import { Clock, TUESDAY, hanako, sampleShop, unwrap } from "./sample";

type Event = Record<string, any>;

/** Plays the part of Google: two calendars, kept in memory. */
class FakeGoogle {
  calendars: Record<string, Map<string, Event>> = { "aoki@example.com": new Map(), "baba@example.com": new Map() };
  refuses: "token" | "writes" | null = null;
  slow = false;

  add(calendar: string, id: string, event: Event) {
    this.calendars[calendar]!.set(id, { id, status: "confirmed", ...event });
  }
  /** Titles and start times of the bookings that a calendar shows. */
  shown(calendar: string) {
    return [...this.calendars[calendar]!.values()]
      .filter((e) => e.status === "confirmed" && e.extendedProperties)
      .map((e) => `${e.summary} ${e.start.dateTime}`);
  }

  answer = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (this.slow) await scheduler.wait(20_000, { signal: init.signal ?? undefined });
    if (url.pathname === "/token") {
      return this.refuses === "token"
        ? Response.json({ error: "invalid_grant" }, { status: 400 })
        : Response.json({ access_token: "a", expires_in: 3600 });
    }
    if (url.pathname === "/revoke") return new Response();
    const [, calendar, id] = /\/calendars\/([^/]+)\/events(?:\/(.+))?$/.exec(decodeURIComponent(url.pathname)) ?? [];
    const events = this.calendars[calendar!];
    if (!events) return new Response("no calendar", { status: 404 });
    const method = init.method ?? "GET";
    if (method === "GET") {
      // One event per page, to see that all pages are read.
      const all = [...events.values()];
      const page = Number(url.searchParams.get("pageToken") ?? 0);
      return Response.json({ items: all.slice(page, page + 1), nextPageToken: all[page + 1] && String(page + 1) });
    }
    if (this.refuses === "writes") return new Response("no", { status: 403 });
    const body = init.body ? (JSON.parse(String(init.body)) as Event) : {};
    if (method === "DELETE") {
      const event = events.get(id!);
      if (!event || event.status === "cancelled") return new Response("gone", { status: 410 });
      event.status = "cancelled";
      return new Response(null, { status: 204 });
    }
    // Google keeps the id of a deleted event, so it cannot be inserted again.
    if (method === "POST" && events.has(body.id)) return new Response("duplicate", { status: 409 });
    events.set(body.id, body);
    return Response.json(body);
  };
}

const at = (time: string) => `${TUESDAY}T${time}`;
const utc = (time: string) => new Date(`${TUESDAY}T${time}:00+09:00`).toISOString();
const period = (from: string, to: string) => ({
  start: { dateTime: `${TUESDAY}T${from}:00+09:00` },
  end: { dateTime: `${TUESDAY}T${to}:00+09:00` },
});

let google: FakeGoogle;
beforeAll(() => prepare());
beforeEach(() => {
  google = new FakeGoogle();
  vi.spyOn(globalThis, "fetch").mockImplementation(google.answer as typeof fetch);
});
afterEach(() => vi.restoreAllMocks());

function withCalendar(
  test: (world: {
    engine: BookingEngine;
    sync: CalendarSync;
    clock: Clock;
    book: (time: string, staffId?: string) => ReturnType<BookingEngine["confirm"]>;
  }) => Promise<void>,
) {
  return runInDurableObject(env.SHOP.get(env.SHOP.newUniqueId()), async (_shop, { storage }) => {
    const clock = new Clock();
    const engine = new BookingEngine(storage, () => clock.now);
    unwrap(engine.configure(sampleShop));
    const sync = new CalendarSync(storage, engine, env, () => clock.now);
    await sync.connect("owner@example.com", "refresh");
    await sync.link({ aoki: "aoki@example.com", baba: "baba@example.com" });
    let calls = 0;
    const book = (time: string, staffId?: string) => {
      const hold = engine.hold({ callId: `c${calls++}`, menuId: "cut", startsAt: at(time), staffId });
      return hold.ok ? engine.confirm({ holdId: hold.value.holdId, ...hanako }) : hold;
    };
    await test({ engine, sync, clock, book });
    await storage.deleteAlarm();
  });
}

it("shows a booking in the staff member's calendar, and follows its changes", () =>
  withCalendar(async ({ engine, sync, clock, book }) => {
    const { bookingId } = unwrap(book("14:00", "aoki"));
    await sync.sync();
    expect(google.shown("aoki@example.com")).toEqual([`Cut サトウ ハナコ 様 ${utc("14:00")}`]);

    clock.now += 1000;
    unwrap(engine.change({ bookingId, startsAt: at("15:00"), staffId: "baba" }));
    await sync.sync();
    expect(google.shown("aoki@example.com")).toEqual([]);
    expect(google.shown("baba@example.com")).toEqual([`Cut サトウ ハナコ 様 ${utc("15:00")}`]);

    // Back to the first calendar, where Google still knows the deleted event.
    clock.now += 1000;
    unwrap(engine.change({ bookingId, staffId: "aoki" }));
    await sync.sync();
    expect(google.shown("aoki@example.com")).toEqual([`Cut サトウ ハナコ 様 ${utc("15:00")}`]);

    unwrap(engine.cancel(bookingId));
    await sync.sync();
    expect(google.shown("aoki@example.com")).toEqual([]);
    expect(sync.status()).toMatchObject({ problem: null, syncedAt: clock.now });
  }));

it("closes the time of other plans for that person only, and opens it when they go", () =>
  withCalendar(async ({ engine, sync, book }) => {
    google.add("aoki@example.com", "free", { ...period("10:00", "19:00"), transparency: "transparent" });
    google.add("aoki@example.com", "lunch", period("13:45", "14:15"));
    await sync.sync();
    expect(book("14:00", "aoki")).toMatchObject({ error: "slot_unavailable" });
    expect(book("14:30", "aoki").ok).toBe(true);
    expect(book("14:00", "baba").ok).toBe(true);
    expect(unwrap(engine.listBlocks(TUESDAY))).toMatchObject([{ staffId: "aoki", fromCalendar: true }]);

    google.calendars["aoki@example.com"]!.get("lunch")!.status = "cancelled";
    await sync.sync();
    expect(unwrap(engine.listBlocks(TUESDAY))).toEqual([]);
  }));

it("closes a whole day on the shop's clock, and keeps the shop's own blocks", () =>
  withCalendar(async ({ engine, sync, book }) => {
    unwrap(engine.addBlock({ staffId: "baba", startsAt: at("13:00"), endsAt: at("14:00") }));
    google.add("aoki@example.com", "off", { start: { date: TUESDAY }, end: { date: "2027-01-13" } });
    await sync.sync();
    expect(book("10:00", "aoki")).toMatchObject({ error: "slot_unavailable" });
    expect(unwrap(engine.listBlocks(TUESDAY))).toHaveLength(2);
    await sync.disconnect();
    expect(unwrap(engine.listBlocks(TUESDAY))).toMatchObject([{ staffId: "baba", fromCalendar: false }]);
    expect(sync.status()).toBeNull();
  }));

it("does not take its own bookings for other plans", () =>
  withCalendar(async ({ engine, sync, book }) => {
    const { bookingId } = unwrap(book("14:00", "aoki"));
    await sync.sync();
    await sync.sync();
    expect(unwrap(engine.listBlocks(TUESDAY))).toEqual([]);
    unwrap(engine.cancel(bookingId));
    expect(book("14:00", "aoki").ok).toBe(true);
  }));

it("looks once more before a booking, but does not keep the caller waiting for Google", () =>
  withCalendar(async ({ sync, clock, book }) => {
    clock.now += 60_000;
    google.add("aoki@example.com", "new", period("14:00", "15:00"));
    await sync.lastLook();
    expect(book("14:00", "aoki")).toMatchObject({ error: "slot_unavailable" });

    clock.now += 60_000;
    google.slow = true;
    const started = Date.now();
    await sync.lastLook();
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(book("16:00", "aoki").ok).toBe(true);
  }));

it("reads closed time even when writing fails, and tries again later", () =>
  withCalendar(async ({ engine, sync, book }) => {
    unwrap(book("14:00", "aoki"));
    google.refuses = "writes";
    google.add("aoki@example.com", "plan", period("16:00", "17:00"));
    await sync.sync();
    expect(sync.status()!.problem).toBe("failed");
    expect(unwrap(engine.listBlocks(TUESDAY))).toHaveLength(1);

    google.refuses = null;
    await sync.sync();
    expect(sync.status()!.problem).toBeNull();
    expect(google.shown("aoki@example.com")).toHaveLength(1);
  }));

it("says so when the owner has withdrawn access", () =>
  withCalendar(async ({ sync }) => {
    google.refuses = "token";
    await sync.connect("owner@example.com", "expired");
    expect(sync.status()!.problem).toBe("access_lost");
  }));
