import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import type { ShopConfig } from "../src/booking/config";
import { BookingEngine } from "../src/booking/engine";
import type { Booking, Result } from "../src/booking/types";

// Sample data: the shop, people and phone numbers are made up.

const everyDayButMonday = [0, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: "10:00", close: "19:00" }));

export const sampleShop: ShopConfig = {
  name: "Sample Salon",
  phone: "03-0000-0000",
  timeZone: "Asia/Tokyo",
  hours: everyDayButMonday,
  closedDates: ["2027-01-20"],
  staff: [
    { id: "aoki", name: "Aoki" },
    { id: "baba", name: "Baba", hours: [{ weekday: 2, open: "13:00", close: "19:00" }] },
  ],
  menus: [
    { id: "cut", name: "Cut", phases: [{ kind: "active", slots: 2 }] },
    {
      id: "color",
      name: "Color",
      phases: [
        { kind: "active", slots: 2 },
        { kind: "wait", slots: 2 },
        { kind: "active", slots: 1 },
      ],
    },
    { id: "perm", name: "Perm", phases: [{ kind: "active", slots: 4 }], staffIds: ["aoki"] },
  ],
  questions: [{ question: "駐車場はありますか", answer: "店の前に 2 台分あります。" }],
  allowOverlap: true,
  holdMinutes: 5,
  minLeadMinutes: 60,
  maxDaysAhead: 60,
  maxCallMinutes: 10,
  maxCallsPerDay: 50,
  maxCallsPerAccount: 3,
};

export const hanako = { name: "サトウ ハナコ", phone: "090-0000-0001" };
export const taro = { name: "スズキ タロウ", phone: "090-0000-0002" };

/** A Tuesday when both sample staff members work. */
export const TUESDAY = "2027-01-12";

export class Clock {
  /** 2027-01-10 09:00 in Tokyo, a Sunday. */
  now = Date.parse("2027-01-10T00:00:00Z");
  set(local: string) {
    this.now = Date.parse(`${local}:00+09:00`);
  }
}

export interface World {
  engine: BookingEngine;
  clock: Clock;
  storage: DurableObjectStorage;
  book(menuId: string, startsAt: string, who?: typeof hanako, staffId?: string): Booking;
}

/** Runs a test against the engine on real Durable Object storage, with a clock the test controls. */
export function withEngine(test: (world: World) => void, changes: Partial<ShopConfig> = {}): Promise<void> {
  return runInDurableObject(env.SHOP.get(env.SHOP.newUniqueId()), (_shop, state) => {
    const clock = new Clock();
    const engine = new BookingEngine(state.storage, () => clock.now);
    unwrap(engine.configure({ ...sampleShop, ...changes }));
    let calls = 0;
    test({
      engine,
      clock,
      storage: state.storage,
      book(menuId, startsAt, who = hanako, staffId) {
        const hold = unwrap(engine.hold({ callId: `book-${calls++}`, menuId, startsAt, staffId }));
        return unwrap(engine.confirm({ holdId: hold.holdId, ...who }));
      },
    });
  });
}

export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error} ${result.detail ?? ""}`);
  return result.value;
}
