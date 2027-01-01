import { describe, expect, it } from "vitest";
import { normalizePhone } from "../src/booking/customer";
import { TUESDAY, hanako, taro, unwrap, withEngine } from "./sample";

const at = (time: string) => `${TUESDAY}T${time}`;
const claims = (storage: DurableObjectStorage) =>
  storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM claims").one().n;

it("accepts phone numbers of every kind", () => {
  // Sample data.
  for (const phone of ["03-0000-0000", "0466-00-0000", "0120-000-000", "0800-000-0000", "050-0000-0000", "060-0000-0000"]) {
    expect(normalizePhone(phone)).toBe(phone.replaceAll("-", ""));
  }
  expect(normalizePhone("+81 90 0000 0001")).toBe("09000000001");
});

describe("hold and confirm", () => {
  it("books what was held", () =>
    withEngine(({ engine }) => {
      const hold = unwrap(engine.hold({ callId: "c1", menuId: "color", startsAt: at("13:00"), staffId: "baba" }));
      expect(hold).toMatchObject({ staffName: "Baba", endsAt: at("15:30"), expiresInSeconds: 300 });
      expect(unwrap(engine.listBookings(TUESDAY, TUESDAY))).toEqual([]);
      const booking = unwrap(engine.confirm({ holdId: hold.holdId, ...hanako }));
      expect(booking).toMatchObject({ status: "confirmed", staffRequested: true, phone: "09000000001" });
      expect(unwrap(engine.listBookings(TUESDAY, TUESDAY))).toEqual([booking]);
    }));

  it("keeps a held slot from other calls until it expires", () =>
    withEngine(({ engine, clock }) => {
      const first = unwrap(engine.hold({ callId: "c1", menuId: "cut", startsAt: at("10:00") }));
      const second = { callId: "c2", menuId: "cut", startsAt: at("10:00") };
      expect(engine.hold(second)).toMatchObject({ error: "slot_unavailable" });
      clock.now += 5 * 60_000;
      expect(engine.hold(second).ok).toBe(true);
      expect(engine.confirm({ holdId: first.holdId, ...hanako })).toMatchObject({ error: "hold_expired" });
    }));

  it("replaces the call's earlier hold, but keeps it when the new time is taken", () =>
    withEngine(({ engine, book }) => {
      book("cut", at("11:00"), taro, "aoki");
      const first = unwrap(engine.hold({ callId: "c1", menuId: "cut", startsAt: at("10:00") }));
      expect(engine.hold({ callId: "c1", menuId: "cut", startsAt: at("11:00") }).ok).toBe(false);
      expect(engine.hold({ callId: "c2", menuId: "cut", startsAt: at("10:00") }).ok).toBe(false);
      const moved = unwrap(engine.hold({ callId: "c1", menuId: "cut", startsAt: at("12:00") }));
      expect(moved.holdId).toBe(first.holdId);
      expect(engine.hold({ callId: "c2", menuId: "cut", startsAt: at("10:00") }).ok).toBe(true);
    }));

  it("creates one booking when the same request arrives twice", () =>
    withEngine(({ engine, book }) => {
      const hold = unwrap(engine.hold({ callId: "c1", menuId: "cut", startsAt: at("14:00") }));
      const first = unwrap(engine.confirm({ holdId: hold.holdId, ...hanako }));
      expect(unwrap(engine.confirm({ holdId: hold.holdId, ...hanako }))).toEqual(first);
      // The whole exchange repeated, for example after a dropped call; the other staff member is free.
      expect(book("cut", at("14:00"), hanako)).toEqual(first);
      expect(unwrap(engine.listBookings(TUESDAY, TUESDAY))).toHaveLength(1);
      // Someone else on the same phone is a separate booking.
      expect(book("cut", at("14:00"), { ...hanako, name: "サトウ ジロウ" }).bookingId).not.toBe(first.bookingId);
    }));

  it("checks the calendar and closing days again at confirmation", () =>
    withEngine(({ engine, storage }) => {
      const hold = unwrap(engine.hold({ callId: "c1", menuId: "cut", startsAt: at("10:00") }));
      engine.addBlock({ staffId: "aoki", startsAt: at("10:30"), endsAt: at("10:45") });
      expect(engine.confirm({ holdId: hold.holdId, ...hanako })).toMatchObject({ error: "slot_unavailable" });
      expect(claims(storage)).toBe(0);
    }));

  it("gives an open request to whoever has less work that day", () =>
    withEngine(({ book }) => {
      book("cut", at("10:00"), taro, "aoki");
      const booking = book("cut", at("14:00"));
      expect(booking).toMatchObject({ staffId: "baba", staffRequested: false });
    }));

  it("refuses times off the grid, outside hours, too soon and too far ahead", () =>
    withEngine(({ engine, clock }) => {
      clock.set(at("10:00"));
      const attempt = (startsAt: string) => engine.hold({ callId: "c", menuId: "cut", startsAt });
      expect(attempt(at("14:10"))).toMatchObject({ error: "slot_unavailable" });
      expect(attempt(at("18:30"))).toMatchObject({ error: "outside_hours" });
      expect(attempt(at("10:30"))).toMatchObject({ error: "too_soon" });
      expect(attempt("2027-04-06T10:00")).toMatchObject({ error: "too_far_ahead" });
      expect(attempt("tomorrow")).toMatchObject({ error: "invalid_input" });
    }));

  it("asks again for a name without a reading or an impossible phone number", () =>
    withEngine(({ engine }) => {
      const { holdId } = unwrap(engine.hold({ callId: "c1", menuId: "cut", startsAt: at("10:00") }));
      expect(engine.confirm({ holdId, ...hanako, name: "佐藤花子" })).toMatchObject({ error: "invalid_name" });
      // Sample data. The second has lost a digit, which is easy to miss in a row of zeros.
      for (const phone of ["0900", "0900000001", "03000000001"]) {
        expect(engine.confirm({ holdId, ...hanako, phone })).toMatchObject({ error: "invalid_phone" });
      }
      expect(engine.confirm({ holdId, ...hanako }).ok).toBe(true);
    }));
});

describe("overlap", () => {
  it("serves another customer while a color is waiting", () =>
    withEngine(({ engine, book }) => {
      book("color", at("10:00"), hanako, "aoki"); // Busy 10:00-11:00 and 12:00-12:30.
      const attempt = (startsAt: string) =>
        engine.hold({ callId: "c", menuId: "cut", startsAt, staffId: "aoki" }).ok;
      expect(attempt(at("10:30"))).toBe(false);
      expect(attempt(at("11:30"))).toBe(false);
      expect(attempt(at("11:00"))).toBe(true);
    }));

  it("lets a color wait over a booking that already exists", () =>
    withEngine(({ book }) => {
      book("cut", at("11:00"), taro, "aoki");
      expect(book("color", at("10:00"), hanako, "aoki").endsAt).toBe(at("12:30"));
    }));

  it("keeps the waiting time closed when the shop turns overlap off", () =>
    withEngine(
      ({ engine, book }) => {
        book("color", at("10:00"), hanako, "aoki");
        expect(engine.hold({ callId: "c", menuId: "cut", startsAt: at("11:00"), staffId: "aoki" })).toMatchObject({
          error: "slot_unavailable",
        });
      },
      { allowOverlap: false },
    ));

  it("has a database guard against two active bookings in one slot", () =>
    withEngine(({ storage, book }) => {
      const { bookingId } = book("cut", at("10:00"), hanako, "aoki");
      const { slot_at } = storage.sql
        .exec<{ slot_at: number }>("SELECT MIN(slot_at) AS slot_at FROM claims WHERE booking_id = ?", bookingId)
        .one();
      expect(() =>
        storage.sql.exec("INSERT INTO claims VALUES ('other', 'aoki', ?, 'active')", slot_at),
      ).toThrow(/UNIQUE/);
    }));
});

describe("lookup", () => {
  it("matches phone, name and time however they are written", () =>
    withEngine(({ engine, book }) => {
      const booking = book("cut", at("10:00"));
      const find = (name: string, phone: string) => engine.lookup({ callId: "c", name, phone, startsAt: at("10:00") });
      expect(unwrap(find("さとうはなこ", "+81 90 0000 0001"))).toEqual(booking);
      expect(unwrap(find("サトウ様", "０９００００００００１"))).toEqual(booking);
    }));

  it("does not say which detail was wrong, and stops guessing after three misses", () =>
    withEngine(({ engine, book }) => {
      book("cut", at("10:00"));
      const right = { ...hanako, startsAt: at("10:00") };
      const wrong = [{ name: "タナカ" }, { phone: "09000000009" }, { startsAt: at("11:00") }];
      for (const detail of wrong) {
        expect(engine.lookup({ callId: "c1", ...right, ...detail })).toEqual({
          ok: false,
          error: "booking_not_matched",
        });
      }
      expect(engine.lookup({ callId: "c1", ...right })).toMatchObject({ error: "too_many_attempts" });
      expect(engine.lookup({ callId: "c2", ...right }).ok).toBe(true);
    }));

  it("ignores holds, cancelled and past bookings", () =>
    withEngine(({ engine, book, clock }) => {
      const cancelled = book("cut", at("10:00"));
      engine.cancel(cancelled.bookingId);
      const find = (startsAt: string) => engine.lookup({ callId: "c", ...hanako, startsAt });
      expect(find(at("10:00")).ok).toBe(false);
      book("cut", at("12:00"));
      clock.set(at("12:00"));
      expect(find(at("12:00")).ok).toBe(false);
    }));
});

describe("change", () => {
  it("moves the booking and frees the old slot, also when repeated", () =>
    withEngine(({ engine, book, storage }) => {
      const { bookingId } = book("cut", at("10:00"), hanako, "aoki");
      const request = { bookingId, startsAt: at("10:30") }; // Overlaps its own old slot.
      const moved = unwrap(engine.change(request));
      expect(moved).toMatchObject({ bookingId, startsAt: at("10:30"), endsAt: at("11:30"), staffId: "aoki" });
      expect(unwrap(engine.change(request))).toEqual(moved);
      expect(claims(storage)).toBe(2);
      expect(engine.hold({ callId: "c", menuId: "cut", startsAt: at("11:30"), staffId: "aoki" }).ok).toBe(true);
    }));

  it("keeps the old booking when the new time is taken", () =>
    withEngine(({ engine, book }) => {
      book("cut", at("15:00"), taro, "aoki");
      const mine = book("cut", at("14:00"), hanako, "aoki");
      expect(engine.change({ bookingId: mine.bookingId, startsAt: at("15:00") })).toMatchObject({
        error: "slot_unavailable",
      });
      expect(unwrap(engine.listBookings(TUESDAY, TUESDAY))).toContainEqual(mine);
      // Anyone will do: the other staff member takes it.
      expect(
        unwrap(engine.change({ bookingId: mine.bookingId, startsAt: at("15:00"), staffId: null })),
      ).toMatchObject({ staffId: "baba", staffRequested: false });
    }));

  it("changes the menu and its length", () =>
    withEngine(({ engine, book }) => {
      const { bookingId } = book("cut", at("10:00"));
      expect(unwrap(engine.change({ bookingId, menuId: "perm" }))).toMatchObject({
        menuName: "Perm",
        startsAt: at("10:00"),
        endsAt: at("12:00"),
      });
    }));

  it("keeps the agreed length when the shop edits the menu later", () =>
    withEngine(({ engine, book }) => {
      const { bookingId } = book("cut", at("10:00"));
      const config = engine.getConfig()!;
      config.menus[0]!.phases = [{ kind: "active", slots: 3 }];
      unwrap(engine.configure(config));
      expect(unwrap(engine.change({ bookingId, startsAt: at("12:00") })).endsAt).toBe(at("13:00"));
    }));
});

describe("cancel", () => {
  it("frees the slot and can be repeated", () =>
    withEngine(({ engine, book, storage }) => {
      const { bookingId } = book("color", at("10:00"));
      const cancelled = unwrap(engine.cancel(bookingId));
      expect(cancelled.status).toBe("cancelled");
      expect(unwrap(engine.cancel(bookingId))).toEqual(cancelled);
      expect(claims(storage)).toBe(0);
      expect(engine.change({ bookingId, startsAt: at("12:00") })).toMatchObject({ error: "booking_cancelled" });
    }));

  it("refuses unknown and started bookings", () =>
    withEngine(({ engine, book, clock }) => {
      const { bookingId } = book("cut", at("10:00"));
      clock.set(at("10:00"));
      expect(engine.cancel(bookingId)).toMatchObject({ error: "booking_started" });
      expect(engine.cancel("nope")).toMatchObject({ error: "booking_not_found" });
    }));
});

describe("reasons and the shop's own entries", () => {
  it("says why a time cannot be booked", () =>
    withEngine(({ engine, book }) => {
      const attempt = (startsAt: string, staffId?: string) => engine.hold({ callId: "c", menuId: "cut", startsAt, staffId });
      expect(attempt("2027-01-18T11:00")).toMatchObject({ error: "closed_day" }); // A Monday.
      expect(attempt("2027-01-20T11:00")).toMatchObject({ error: "closed_day" });
      expect(attempt(at("09:00"))).toMatchObject({ error: "outside_hours" });
      expect(attempt(at("11:00"), "baba")).toMatchObject({ error: "staff_off" });
      book("cut", at("11:00"));
      expect(attempt(at("11:00"), "aoki")).toMatchObject({ error: "slot_unavailable" });
    }));

  it("lets the shop enter and correct a visit that is running, but not callers", () =>
    withEngine(({ engine, clock }) => {
      clock.set(at("13:10"));
      const request = { callId: "c", menuId: "cut", startsAt: at("13:00") };
      expect(engine.hold(request)).toMatchObject({ error: "too_soon" });
      expect(engine.hold({ ...request, startsAt: at("12:30") }, "shop")).toMatchObject({ error: "too_soon" });
      const { holdId } = unwrap(engine.hold(request, "shop"));
      const { bookingId, staffId } = unwrap(engine.confirm({ holdId, ...hanako }));

      const other = staffId === "aoki" ? "baba" : "aoki";
      clock.set(at("13:40"));
      expect(engine.change({ bookingId, staffId: other })).toMatchObject({ error: "booking_started" });
      expect(unwrap(engine.change({ bookingId, staffId: other }, "shop"))).toMatchObject({ staffId: other, startsAt: at("13:00") });
      expect(engine.cancel(bookingId)).toMatchObject({ error: "booking_started" });
      clock.set(at("14:00"));
      expect(engine.cancel(bookingId, "shop")).toMatchObject({ error: "booking_started" });
      clock.set(at("13:50"));
      expect(engine.cancel(bookingId, "shop").ok).toBe(true);
    }));

  it("finds the bookings that new settings would leave without a place", () =>
    withEngine(({ engine, book }) => {
      const early = book("cut", at("10:00"), hanako, "aoki");
      const late = book("cut", at("18:00"), taro, "baba");
      const ids = (changes: object) =>
        unwrap(engine.strandedBy({ ...engine.getConfig()!, ...changes })).map((b) => b.bookingId);
      const { staff, hours, menus } = engine.getConfig()!;
      expect(ids({})).toEqual([]);
      expect(ids({ closedDates: [TUESDAY] })).toEqual([early.bookingId, late.bookingId]);
      expect(ids({ hours: hours.map((h) => ({ ...h, close: "18:00" })) })).toEqual([late.bookingId]);
      const aokiGone = { staff: staff.slice(1), menus: menus.slice(0, 2) };
      expect(ids(aokiGone)).toEqual([early.bookingId]);
      expect(engine.strandedBy({ ...engine.getConfig()!, name: "" })).toMatchObject({ error: "invalid_config" });

      // What is already out of place is not news.
      unwrap(engine.configure({ ...engine.getConfig()!, ...aokiGone }));
      expect(ids({ maxDaysAhead: 30 })).toEqual([]);
      expect(unwrap(engine.change({ bookingId: early.bookingId, startsAt: at("14:00"), staffId: null }, "shop"))).toMatchObject({ staffId: "baba" });
    }));
});
