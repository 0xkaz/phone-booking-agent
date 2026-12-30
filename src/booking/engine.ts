import { configProblem, type Menu, type OpenPeriod, type Phase, type ShopConfig, type Staff } from "./config";
import { normalizeName, normalizePhone, sameName } from "./customer";
import { migrate } from "../schema";
import {
  SLOT_MINUTES,
  SLOT_MS,
  addDays,
  isDate,
  parseLocal,
  parseTime,
  toEpoch,
  toLocal,
  weekday,
  type LocalMoment,
} from "./time";
import type {
  Block,
  Booking,
  ChangeRequest,
  ConfirmRequest,
  ErrorCode,
  Hold,
  HoldRequest,
  LookupRequest,
  NewBlock,
  Opening,
  OpeningsQuery,
  Requester,
  Result,
  UnsyncedBooking,
} from "./types";

const MAX_SEARCH_DAYS = 31;
const DEFAULT_OPENINGS = 5;
const MAX_LOOKUP_FAILURES = 3;

type BookingRow = {
  id: string;
  status: "held" | "confirmed" | "cancelled";
  call_id: string;
  menu_id: string;
  menu_name: string;
  phases: string;
  staff_id: string;
  staff_name: string;
  staff_requested: number;
  starts_at: number;
  ends_at: number;
  expires_at: number | null;
  name: string | null;
  phone: string | null;
  updated_at: number;
  calendar_id: string | null;
  synced_version: number | null;
};

type SlotKind = Phase["kind"];

/** What is already taken in a stretch of time. */
interface Occupancy {
  claims: Map<string, Set<SlotKind>>;
  blocks: { staff_id: string | null; starts_at: number; ends_at: number }[];
}

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (error: ErrorCode, detail?: string): { ok: false; error: ErrorCode; detail?: string } =>
  detail === undefined ? { ok: false, error } : { ok: false, error, detail };

/** Settings written before these existed do not have them. */
const withDefaults = (config: ShopConfig): ShopConfig => ({
  ...config,
  questions: config.questions ?? [],
  maxCallsPerAccount: config.maxCallsPerAccount ?? 3,
});

/**
 * Decides what is free and what is booked for one shop. The conversation layer
 * only relays requests; every rule about slots is enforced here.
 */
export class BookingEngine {
  private readonly sql: SqlStorage;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly now: () => number = Date.now,
  ) {
    this.sql = storage.sql;
    migrate(storage);
  }

  configure(config: ShopConfig): Result<null> {
    let problem: string | null;
    try {
      problem = configProblem(config);
    } catch {
      problem = "a setting is missing or of the wrong type";
    }
    if (problem) return fail("invalid_config", problem);
    this.sql.exec(
      "INSERT INTO config (id, json) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json",
      JSON.stringify(config),
    );
    return ok(null);
  }

  /** Takes over settings that are not stored yet, because the shop is new or the setting is. */
  adopt(initial: ShopConfig): boolean {
    const row = this.sql.exec<{ json: string }>("SELECT json FROM config").toArray()[0];
    const stored = row ? (JSON.parse(row.json) as Partial<ShopConfig>) : {};
    if (Object.keys(initial).every((key) => key in stored)) return true;
    return this.configure(withDefaults({ ...initial, ...stored })).ok;
  }

  getConfig(): ShopConfig | null {
    const row = this.sql.exec<{ json: string }>("SELECT json FROM config").toArray()[0];
    if (!row) return null;
    return withDefaults(JSON.parse(row.json) as ShopConfig);
  }

  findOpenings(query: OpeningsQuery, by: Requester = "caller"): Result<Opening[]> {
    return this.run((config) => {
      const toDate = query.toDate ?? query.fromDate;
      const near = query.near === undefined ? null : parseTime(query.near);
      if (!isDate(query.fromDate) || !isDate(toDate) || toDate < query.fromDate) return fail("invalid_input");
      if (query.near !== undefined && near === null) return fail("invalid_input");
      const menu = config.menus.find((m) => m.id === query.menuId);
      if (!menu) return fail("unknown_menu");
      const staff = this.candidates(config, menu, query.staffId);
      if (!staff) return fail("unknown_staff");

      const limit = query.limit ?? DEFAULT_OPENINGS;
      const kinds = slotKinds(menu.phases);
      const own = query.bookingId ?? (query.callId === undefined ? undefined : this.heldBy(query.callId)?.id);
      const openings: Opening[] = [];
      for (let day = 0; day < MAX_SEARCH_DAYS && openings.length < limit; day++) {
        const date = addDays(query.fromDate, day);
        if (date > toDate) break;
        openings.push(
          ...this.openingsOn(config, date, kinds, staff, near, by, own).slice(0, limit - openings.length),
        );
      }
      return ok(openings);
    });
  }

  /** Reserves a slot while the agent reads the details back. A call has at most one hold. */
  hold(request: HoldRequest, by: Requester = "caller"): Result<Hold> {
    return this.run((config) => {
      const start = parseLocal(request.startsAt, config.timeZone);
      if (!start || !request.callId) return fail("invalid_input");
      const menu = config.menus.find((m) => m.id === request.menuId);
      if (!menu) return fail("unknown_menu");
      const candidates = this.candidates(config, menu, request.staffId);
      if (!candidates) return fail("unknown_staff");
      const badTime = this.timeProblem(config, start, by);
      if (badTime) return fail(badTime);

      const previous = this.heldBy(request.callId);
      const staff = this.pickStaff(config, start, menu.phases, candidates, previous?.id, previous?.staff_id);
      // A failed attempt leaves the call's earlier hold in place.
      if (!staff) return fail(whyNot(config, candidates, start, slotKinds(menu.phases).length));

      const id = previous?.id ?? crypto.randomUUID();
      const now = this.now();
      const holdMs = config.holdMinutes * 60_000;
      const endsAt = start.epoch + slotKinds(menu.phases).length * SLOT_MS;
      this.release(id);
      this.sql.exec("DELETE FROM bookings WHERE id = ?", id);
      this.sql.exec(
        `INSERT INTO bookings (id, status, call_id, menu_id, menu_name, phases, staff_id, staff_name,
           staff_requested, starts_at, ends_at, expires_at, created_at, updated_at)
         VALUES (?, 'held', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        request.callId,
        menu.id,
        menu.name,
        JSON.stringify(menu.phases),
        staff.id,
        staff.name,
        request.staffId === undefined ? 0 : 1,
        start.epoch,
        endsAt,
        now + holdMs,
        now,
        now,
      );
      this.claim(id, staff.id, start.epoch, menu.phases);
      return ok({
        holdId: id,
        menuName: menu.name,
        staffId: staff.id,
        staffName: staff.name,
        startsAt: request.startsAt,
        endsAt: toLocal(endsAt, config.timeZone),
        expiresInSeconds: holdMs / 1000,
      });
    });
  }

  /** Turns a hold into a booking. Repeating the request returns the same booking. */
  confirm(request: ConfirmRequest): Result<Booking> {
    return this.run((config) => {
      const name = normalizeName(request.name);
      if (!name) return fail("invalid_name");
      const phone = normalizePhone(request.phone);
      if (!phone) return fail("invalid_phone");
      const row = this.byId(request.holdId);
      if (!row) return fail("hold_expired");
      if (row.status === "cancelled") return fail("booking_cancelled");
      if (row.status === "confirmed") return ok(toBooking(row, config));

      const twin = this.sql
        .exec<BookingRow>(
          "SELECT * FROM bookings WHERE status = 'confirmed' AND starts_at = ? AND menu_id = ? AND phone = ?",
          row.starts_at,
          row.menu_id,
          phone,
        )
        .toArray()
        .find((b) => sameName(b.name!, name));
      if (twin) {
        this.dropHold(row.id);
        return ok(toBooking(twin, config));
      }

      // The shop may have closed the slot since it was held.
      const start = parseLocal(toLocal(row.starts_at, config.timeZone), config.timeZone)!;
      const staff = config.staff.filter((s) => s.id === row.staff_id);
      if (!this.pickStaff(config, start, JSON.parse(row.phases) as Phase[], staff, row.id)) {
        this.dropHold(row.id);
        return fail("slot_unavailable");
      }
      this.sql.exec(
        "UPDATE bookings SET status = 'confirmed', expires_at = NULL, name = ?, phone = ?, updated_at = ? WHERE id = ?",
        name,
        phone,
        this.now(),
        row.id,
      );
      return ok(toBooking(this.byId(row.id)!, config));
    });
  }

  /** Frees whatever a finished call was still holding. */
  releaseHold(callId: string): void {
    this.storage.transactionSync(() => {
      const held = "SELECT id FROM bookings WHERE status = 'held' AND call_id = ?";
      this.sql.exec(`DELETE FROM claims WHERE booking_id IN (${held})`, callId);
      this.sql.exec("DELETE FROM bookings WHERE status = 'held' AND call_id = ?", callId);
    });
  }

  /** Finds an upcoming booking only when phone, name and start time all match. */
  lookup(request: LookupRequest): Result<Booking> {
    return this.run((config) => {
      const failures = this.sql
        .exec<{ count: number }>("SELECT count FROM lookup_failures WHERE call_id = ?", request.callId)
        .toArray()[0];
      if (failures && failures.count >= MAX_LOOKUP_FAILURES) return fail("too_many_attempts");

      // Unusable input is not a guess, so it does not count as a failure.
      const name = normalizeName(request.name);
      if (!name) return fail("invalid_name");
      const phone = normalizePhone(request.phone);
      if (!phone) return fail("invalid_phone");
      const start = parseLocal(request.startsAt, config.timeZone);
      if (!start || !request.callId) return fail("invalid_input");

      const match = this.sql
        .exec<BookingRow>(
          "SELECT * FROM bookings WHERE status = 'confirmed' AND starts_at = ? AND phone = ? AND starts_at > ?",
          start.epoch,
          phone,
          this.now(),
        )
        .toArray()
        .find((b) => sameName(b.name!, name));
      if (match) return ok(toBooking(match, config));
      this.sql.exec(
        `INSERT INTO lookup_failures (call_id, count) VALUES (?, 1)
         ON CONFLICT (call_id) DO UPDATE SET count = count + 1`,
        request.callId,
      );
      return fail("booking_not_matched");
    });
  }

  /** Moves a booking in one step: if the new slot is taken, the old one is kept. */
  change(request: ChangeRequest, by: Requester = "caller"): Result<Booking> {
    return this.run((config) => {
      const row = this.editable(request.bookingId, by);
      if ("error" in row) return row;
      const start = parseLocal(request.startsAt ?? toLocal(row.starts_at, config.timeZone), config.timeZone);
      if (!start) return fail("invalid_input");

      // Without a new menu, keep the lengths agreed at booking time even if the menu was edited since.
      const newMenu = request.menuId !== undefined && request.menuId !== row.menu_id;
      const menu = config.menus.find((m) => m.id === (request.menuId ?? row.menu_id));
      if (newMenu && !menu) return fail("unknown_menu");
      const target: Menu = newMenu
        ? menu!
        : {
            id: row.menu_id,
            name: row.menu_name,
            phases: JSON.parse(row.phases) as Phase[],
            staffIds: menu?.staffIds,
          };

      const kept = row.staff_requested ? row.staff_id : undefined;
      const requested = request.staffId === undefined ? kept : (request.staffId ?? undefined);
      const staffRequested = requested === undefined ? 0 : 1;
      const stillHere = config.staff.some((s) => s.id === row.staff_id);
      const sameStaff = stillHere && (requested === undefined || requested === row.staff_id);
      if (start.epoch === row.starts_at && !newMenu && sameStaff) {
        this.sql.exec("UPDATE bookings SET staff_requested = ? WHERE id = ?", staffRequested, row.id);
        return ok(toBooking(this.byId(row.id)!, config));
      }

      const candidates = this.candidates(config, target, requested);
      if (!candidates) return fail("unknown_staff");
      // The shop may hand over a visit that has begun without moving it.
      const badTime = by === "shop" && start.epoch === row.starts_at ? null : this.timeProblem(config, start, by);
      if (badTime) return fail(badTime);
      const staff = this.pickStaff(config, start, target.phases, candidates, row.id, row.staff_id);
      if (!staff) return fail(whyNot(config, candidates, start, slotKinds(target.phases).length));

      this.release(row.id);
      this.claim(row.id, staff.id, start.epoch, target.phases);
      this.sql.exec(
        `UPDATE bookings SET menu_id = ?, menu_name = ?, phases = ?, staff_id = ?, staff_name = ?,
           staff_requested = ?, starts_at = ?, ends_at = ?, updated_at = ? WHERE id = ?`,
        target.id,
        target.name,
        JSON.stringify(target.phases),
        staff.id,
        staff.name,
        staffRequested,
        start.epoch,
        start.epoch + slotKinds(target.phases).length * SLOT_MS,
        this.now(),
        row.id,
      );
      return ok(toBooking(this.byId(row.id)!, config));
    });
  }

  /** Repeating a cancellation succeeds and changes nothing. */
  cancel(bookingId: string, by: Requester = "caller"): Result<Booking> {
    return this.run((config) => {
      const row = this.byId(bookingId);
      if (row?.status === "cancelled") return ok(toBooking(row, config));
      const editable = this.editable(bookingId, by);
      if ("error" in editable) return editable;
      this.release(bookingId);
      this.sql.exec(
        "UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ?",
        this.now(),
        bookingId,
      );
      return ok(toBooking(this.byId(bookingId)!, config));
    });
  }

  /** Confirmed bookings starting on the given dates, both included. */
  listBookings(fromDate: string, toDate: string): Result<Booking[]> {
    return this.run((config) => {
      if (!isDate(fromDate) || !isDate(toDate)) return fail("invalid_input");
      const from = toEpoch(fromDate, 0, config.timeZone);
      const to = toEpoch(addDays(toDate, 1), 0, config.timeZone);
      if (from === null || to === null) return fail("invalid_input");
      const rows = this.sql.exec<BookingRow>(
        `SELECT * FROM bookings WHERE status = 'confirmed' AND starts_at >= ? AND starts_at < ?
         ORDER BY starts_at, staff_id`,
        from,
        to,
      );
      return ok(rows.toArray().map((row) => toBooking(row, config)));
    });
  }

  /** Bookings made in one call, including those cancelled since. */
  bookingsOfCall(callId: string): Booking[] {
    const config = this.getConfig();
    if (!config) return [];
    return this.sql
      .exec<BookingRow>("SELECT * FROM bookings WHERE call_id = ? AND status <> 'held' ORDER BY starts_at", callId)
      .toArray()
      .map((row) => toBooking(row, config));
  }

  /** Upcoming bookings made in calls that were placed with a Google account. */
  upcomingOfAccount(account: string): Booking[] {
    const config = this.getConfig();
    if (!config) return [];
    return this.sql
      .exec<BookingRow>(
        `SELECT bookings.* FROM bookings JOIN calls ON calls.id = bookings.call_id
         WHERE calls.account = ? AND bookings.status = 'confirmed' AND bookings.starts_at > ?
         ORDER BY bookings.starts_at`,
        account,
        this.now(),
      )
      .toArray()
      .map((row) => toBooking(row, config));
  }

  getBooking(bookingId: string): Booking | null {
    const config = this.getConfig();
    const row = this.byId(bookingId);
    return config && row && row.status !== "held" ? toBooking(row, config) : null;
  }

  /** The Google account whose call a booking was made in. Bookings entered by the shop have none. */
  accountOf(bookingId: string): string | null {
    const row = this.sql
      .exec<{ account: string | null }>(
        "SELECT calls.account FROM bookings JOIN calls ON calls.id = bookings.call_id WHERE bookings.id = ?",
        bookingId,
      )
      .toArray()[0];
    return row?.account ?? null;
  }

  /** Upcoming bookings that new settings would leave on a closed day, outside working hours or without their staff member. */
  strandedBy(next: ShopConfig): Result<Booking[]> {
    let problem: string | null;
    try {
      problem = configProblem(next);
    } catch {
      problem = "a setting is missing or of the wrong type";
    }
    if (problem) return fail("invalid_config", problem);
    return this.run((config) => {
      const stands = (settings: ShopConfig, row: BookingRow) => {
        const start = parseLocal(toLocal(row.starts_at, config.timeZone), config.timeZone)!;
        const staff = settings.staff.filter((s) => s.id === row.staff_id);
        return whyNot(settings, staff, start, (row.ends_at - row.starts_at) / SLOT_MS) === "slot_unavailable";
      };
      const rows = this.sql
        .exec<BookingRow>("SELECT * FROM bookings WHERE status = 'confirmed' AND ends_at > ? ORDER BY starts_at", this.now())
        .toArray();
      return ok(rows.filter((row) => stands(config, row) && !stands(next, row)).map((row) => toBooking(row, config)));
    });
  }

  /** Blocks that touch a day. */
  listBlocks(date: string): Result<Block[]> {
    return this.run((config) => {
      const from = isDate(date) ? toEpoch(date, 0, config.timeZone) : null;
      if (from === null) return fail("invalid_input");
      const blocks = this.sql
        .exec<{ id: string; staff_id: string | null; starts_at: number; ends_at: number; from_calendar: number }>(
          "SELECT * FROM blocks WHERE ends_at > ? AND starts_at < ? ORDER BY starts_at",
          from,
          from + 48 * SLOT_MS,
        )
        .toArray();
      return ok(
        blocks.map((b) => ({
          blockId: b.id,
          staffId: b.staff_id,
          startsAt: toLocal(b.starts_at, config.timeZone),
          endsAt: toLocal(b.ends_at, config.timeZone),
          fromCalendar: b.from_calendar === 1,
        })),
      );
    });
  }

  /** Closes a stretch of time. Bookings already made in it are left alone. */
  addBlock(block: NewBlock): Result<{ blockId: string }> {
    return this.run((config) => {
      const start = parseLocal(block.startsAt, config.timeZone);
      const end = parseLocal(block.endsAt, config.timeZone);
      if (!start || !end || end.epoch <= start.epoch) return fail("invalid_input");
      if (block.staffId !== null && !config.staff.some((s) => s.id === block.staffId)) return fail("unknown_staff");
      const blockId = crypto.randomUUID();
      this.sql.exec(
        "INSERT INTO blocks (id, staff_id, starts_at, ends_at) VALUES (?, ?, ?, ?)",
        blockId,
        block.staffId,
        start.epoch,
        end.epoch,
      );
      return ok({ blockId });
    });
  }

  removeBlock(blockId: string): Result<null> {
    this.sql.exec("DELETE FROM blocks WHERE id = ? AND from_calendar = 0", blockId);
    return ok(null);
  }

  /** Upcoming bookings whose copy in the calendars is missing, out of date or in the wrong calendar. */
  unsyncedBookings(calendars: Record<string, string>): UnsyncedBooking[] {
    const config = this.getConfig();
    if (!config) return [];
    return this.sql
      .exec<BookingRow>("SELECT * FROM bookings WHERE status <> 'held' AND ends_at > ? ORDER BY starts_at", this.now())
      .toArray()
      .filter((row) => {
        const target = row.status === "confirmed" ? (calendars[row.staff_id] ?? null) : null;
        return row.calendar_id !== target || (target !== null && row.synced_version !== row.updated_at);
      })
      .map((row) => ({
        booking: toBooking(row, config),
        calendarId: row.calendar_id,
        version: row.updated_at,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
      }));
  }

  markSynced(bookingId: string, calendarId: string | null, version: number): void {
    this.sql.exec("UPDATE bookings SET calendar_id = ?, synced_version = ? WHERE id = ?", calendarId, version, bookingId);
  }

  /** Closes the times that a staff member's calendar shows as busy, and only those. */
  setCalendarBlocks(staffId: string, periods: { startsAt: number; endsAt: number }[]): void {
    this.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM blocks WHERE from_calendar = 1 AND staff_id = ?", staffId);
      for (const { startsAt, endsAt } of periods) {
        this.sql.exec(
          "INSERT INTO blocks (id, staff_id, starts_at, ends_at, from_calendar) VALUES (?, ?, ?, ?, 1)",
          crypto.randomUUID(),
          staffId,
          startsAt,
          endsAt,
        );
      }
    });
  }

  keepCalendarBlocksOf(staffIds: string[]): void {
    this.sql.exec(
      "DELETE FROM blocks WHERE from_calendar = 1 AND staff_id NOT IN (SELECT value FROM json_each(?))",
      JSON.stringify(staffIds),
    );
  }

  forgetCalendars(): void {
    this.keepCalendarBlocksOf([]);
    this.sql.exec("UPDATE bookings SET calendar_id = NULL, synced_version = NULL WHERE calendar_id IS NOT NULL");
  }

  /** Runs one operation atomically against the current config, with expired holds already gone. */
  private run<T>(operation: (config: ShopConfig) => Result<T>): Result<T> {
    return this.storage.transactionSync(() => {
      const config = this.getConfig();
      if (!config) return fail("not_configured");
      const expired = "SELECT id FROM bookings WHERE status = 'held' AND expires_at <= ?";
      this.sql.exec(`DELETE FROM claims WHERE booking_id IN (${expired})`, this.now());
      this.sql.exec("DELETE FROM bookings WHERE status = 'held' AND expires_at <= ?", this.now());
      return operation(config);
    });
  }

  private byId(id: string): BookingRow | undefined {
    return this.sql.exec<BookingRow>("SELECT * FROM bookings WHERE id = ?", id).toArray()[0];
  }

  private heldBy(callId: string): BookingRow | undefined {
    return this.sql
      .exec<BookingRow>("SELECT * FROM bookings WHERE status = 'held' AND call_id = ?", callId)
      .toArray()[0];
  }

  private editable(id: string, by: Requester): BookingRow | { ok: false; error: ErrorCode } {
    const row = this.byId(id);
    if (!row || row.status === "held") return fail("booking_not_found");
    if (row.status === "cancelled") return fail("booking_cancelled");
    if ((by === "shop" ? row.ends_at : row.starts_at) <= this.now()) return fail("booking_started");
    return row;
  }

  private claim(bookingId: string, staffId: string, start: number, phases: Phase[]): void {
    slotKinds(phases).forEach((kind, i) => {
      this.sql.exec(
        "INSERT INTO claims (booking_id, staff_id, slot_at, kind) VALUES (?, ?, ?, ?)",
        bookingId,
        staffId,
        start + i * SLOT_MS,
        kind,
      );
    });
  }

  private release(bookingId: string): void {
    this.sql.exec("DELETE FROM claims WHERE booking_id = ?", bookingId);
  }

  private dropHold(id: string): void {
    this.release(id);
    this.sql.exec("DELETE FROM bookings WHERE id = ?", id);
  }

  /** Staff who can do the menu, narrowed to the requested one; null when that person cannot. */
  private candidates(config: ShopConfig, menu: Menu, staffId?: string): Staff[] | null {
    const able = config.staff.filter((s) => !menu.staffIds || menu.staffIds.includes(s.id));
    if (staffId === undefined) return able;
    const requested = able.filter((s) => s.id === staffId);
    return requested.length > 0 ? requested : null;
  }

  private timeProblem(config: ShopConfig, start: LocalMoment, by: Requester): ErrorCode | null {
    if (start.epoch < this.earliest(config, by)) return "too_soon";
    if (start.date > this.lastDate(config)) return "too_far_ahead";
    return null;
  }

  /** The shop can still enter someone who has just walked in, in the slot that is running. */
  private earliest(config: ShopConfig, by: Requester): number {
    if (by === "shop") return this.now() - SLOT_MS + 1;
    return this.now() + config.minLeadMinutes * 60_000;
  }

  private lastDate(config: ShopConfig): string {
    return addDays(toLocal(this.now(), config.timeZone).slice(0, 10), config.maxDaysAhead);
  }

  private openingsOn(
    config: ShopConfig,
    date: string,
    kinds: SlotKind[],
    staff: Staff[],
    near: number | null,
    by: Requester,
    ignoreBookingId?: string,
  ): Opening[] {
    if (date > this.lastDate(config) || config.closedDates.includes(date)) return [];
    const dayStart = toEpoch(date, 0, config.timeZone);
    if (dayStart === null) return [];
    const occupancy = this.occupancy(dayStart, dayStart + 48 * SLOT_MS, ignoreBookingId);
    const found: { minute: number; opening: Opening }[] = [];
    for (let slot = 0; slot + kinds.length <= 48; slot++) {
      const minute = slot * SLOT_MINUTES;
      const epoch = dayStart + slot * SLOT_MS;
      if (epoch < this.earliest(config, by)) continue;
      const start = { date, minute, epoch };
      const free = staff.filter((s) => this.fits(config, s, start, kinds, occupancy));
      if (free.length === 0) continue;
      found.push({
        minute,
        opening: {
          startsAt: toLocal(epoch, config.timeZone),
          endsAt: toLocal(epoch + kinds.length * SLOT_MS, config.timeZone),
          staff: free.map(({ id, name }) => ({ id, name })),
        },
      });
    }
    if (near !== null) found.sort((a, b) => Math.abs(a.minute - near) - Math.abs(b.minute - near));
    return found.map((f) => f.opening);
  }

  /** The preferred person if free, otherwise whoever has the least work that day. */
  private pickStaff(
    config: ShopConfig,
    start: LocalMoment,
    phases: Phase[],
    candidates: Staff[],
    ignoreBookingId?: string,
    preferredId?: string,
  ): Staff | null {
    const kinds = slotKinds(phases);
    const dayStart = start.epoch - start.minute * 60_000;
    const occupancy = this.occupancy(dayStart, dayStart + 48 * SLOT_MS, ignoreBookingId);
    const free = candidates.filter((s) => this.fits(config, s, start, kinds, occupancy));
    const preferred = free.find((s) => s.id === preferredId);
    if (preferred) return preferred;
    const load = (s: Staff) =>
      [...occupancy.claims].filter(([key, kinds]) => key.startsWith(`${s.id}@`) && kinds.has("active")).length;
    return free.sort((a, b) => load(a) - load(b))[0] ?? null;
  }

  private fits(
    config: ShopConfig,
    staff: Staff,
    start: LocalMoment,
    kinds: SlotKind[],
    occupancy: Occupancy,
  ): boolean {
    if (start.minute % SLOT_MINUTES !== 0 || config.closedDates.includes(start.date)) return false;
    const day = weekday(start.date);
    return kinds.every((kind, i) => {
      const minute = start.minute + i * SLOT_MINUTES;
      if (!isOpen(config.hours, day, minute)) return false;
      if (staff.hours && !isOpen(staff.hours, day, minute)) return false;

      const slot = start.epoch + i * SLOT_MS;
      const blocked = occupancy.blocks.some(
        (b) =>
          (b.staff_id === null || b.staff_id === staff.id) && b.starts_at < slot + SLOT_MS && b.ends_at > slot,
      );
      if (blocked) return false;

      const taken = occupancy.claims.get(`${staff.id}@${slot}`);
      if (!taken) return true;
      // With overlap allowed, only two active phases collide.
      return config.allowOverlap && !(kind === "active" && taken.has("active"));
    });
  }

  private occupancy(from: number, to: number, ignoreBookingId = ""): Occupancy {
    const claims: Occupancy["claims"] = new Map();
    for (const row of this.sql.exec<{ staff_id: string; slot_at: number; kind: SlotKind }>(
      "SELECT staff_id, slot_at, kind FROM claims WHERE slot_at >= ? AND slot_at < ? AND booking_id <> ?",
      from,
      to,
      ignoreBookingId,
    )) {
      const key = `${row.staff_id}@${row.slot_at}`;
      claims.set(key, (claims.get(key) ?? new Set()).add(row.kind));
    }
    const blocks = this.sql
      .exec<Occupancy["blocks"][number]>(
        "SELECT staff_id, starts_at, ends_at FROM blocks WHERE ends_at > ? AND starts_at < ?",
        from,
        to,
      )
      .toArray();
    return { claims, blocks };
  }
}

function slotKinds(phases: Phase[]): SlotKind[] {
  return phases.flatMap((phase) => Array<SlotKind>(phase.slots).fill(phase.kind));
}

function isOpen(hours: OpenPeriod[], day: number, minute: number): boolean {
  return hours.some(
    (p) => p.weekday === day && parseTime(p.open)! <= minute && minute + SLOT_MINUTES <= parseTime(p.close)!,
  );
}

/** Why nobody can take a start: closed, outside working hours or, failing those, taken. */
function whyNot(config: ShopConfig, candidates: Staff[], start: LocalMoment, slots: number): ErrorCode {
  const day = weekday(start.date);
  const within = (hours: OpenPeriod[]) =>
    Array.from({ length: slots }, (_, i) => start.minute + i * SLOT_MINUTES).every((minute) => isOpen(hours, day, minute));
  if (config.closedDates.includes(start.date) || !config.hours.some((p) => p.weekday === day)) return "closed_day";
  if (!within(config.hours)) return "outside_hours";
  if (!candidates.some((s) => !s.hours || within(s.hours))) return "staff_off";
  return "slot_unavailable";
}

function toBooking(row: BookingRow, config: ShopConfig): Booking {
  return {
    bookingId: row.id,
    status: row.status === "cancelled" ? "cancelled" : "confirmed",
    menuId: row.menu_id,
    menuName: row.menu_name,
    staffId: row.staff_id,
    staffName: row.staff_name,
    staffRequested: row.staff_requested === 1,
    startsAt: toLocal(row.starts_at, config.timeZone),
    endsAt: toLocal(row.ends_at, config.timeZone),
    name: row.name!,
    phone: row.phone!,
    phases: JSON.parse(row.phases) as Phase[],
  };
}
