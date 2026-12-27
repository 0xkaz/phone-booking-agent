import type { BookingEngine } from "../booking/engine";
import { AccessLost, GoogleCalendar, type Calendar } from "./google";
import type { CalendarProblem, CalendarStatus } from "./status";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SYNC_EVERY_MS = 5 * 60 * 1000;
/** A calendar read this recently is not read again before a booking. */
const FRESH_MS = 10_000;
/** How long a caller waits for the last look at the calendars. */
const LAST_LOOK_MS = 3_000;

interface ConnectionRow extends Record<string, SqlStorageValue> {
  email: string;
  refresh_token: string;
  synced_at: number | null;
  problem: CalendarProblem | null;
}

/**
 * Keeps one shop's bookings and its staff's Google calendars in step. The
 * shop's own database decides; calendars get a copy of the bookings, and other
 * plans found in them close time.
 */
export class CalendarSync {
  private client: { token: string; google: GoogleCalendar } | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private lastRead = 0;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly engine: BookingEngine,
    private readonly env: Env,
    private readonly now: () => number = Date.now,
  ) {}

  status(): CalendarStatus | null {
    const row = this.connection();
    return row && { email: row.email, links: this.links(), syncedAt: row.synced_at, problem: row.problem };
  }

  /** Remembers the account. Links survive when the same or another account is connected again. */
  async connect(email: string, refreshToken: string): Promise<void> {
    this.storage.sql.exec(
      `INSERT INTO calendar_connection (id, email, refresh_token) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET email = excluded.email, refresh_token = excluded.refresh_token, problem = NULL`,
      email,
      refreshToken,
    );
    await this.sync();
  }

  /** Stops the sync. Events already written stay in the calendars. */
  async disconnect(): Promise<void> {
    const google = this.google();
    this.storage.transactionSync(() => {
      this.storage.sql.exec("DELETE FROM calendar_connection");
      this.storage.sql.exec("DELETE FROM calendar_links");
      this.engine.forgetCalendars();
    });
    await this.storage.deleteAlarm();
    await google?.revoke().catch((error: unknown) => console.error("could not revoke calendar access", error));
  }

  async calendars(): Promise<Calendar[]> {
    return (await this.google()?.calendars()) ?? [];
  }

  /** Chooses the calendar of each staff member. Those left out are not synced. */
  async link(links: Record<string, string>): Promise<void> {
    this.storage.transactionSync(() => {
      this.storage.sql.exec("DELETE FROM calendar_links");
      for (const [staffId, calendarId] of Object.entries(links)) {
        this.storage.sql.exec("INSERT INTO calendar_links (staff_id, calendar_id) VALUES (?, ?)", staffId, calendarId);
      }
      this.engine.keepCalendarBlocksOf(Object.keys(links));
    });
    await this.sync();
  }

  /** Writes and reads everything. Calls made while it runs lead to one more run. */
  sync(): Promise<void> {
    if (this.running) this.again = true;
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Looks at the calendars once more before a booking. If Google is slow or down, the last reading counts. */
  async lastLook(): Promise<void> {
    const google = this.google();
    if (!google || this.now() - this.lastRead < FRESH_MS) return;
    const reading = this.read(google).catch((error: unknown) => console.error("could not read calendars", error));
    await Promise.race([reading, scheduler.wait(LAST_LOOK_MS)]);
  }

  private async run(): Promise<void> {
    do {
      this.again = false;
      const google = this.google();
      if (!google) return;
      let problem: CalendarProblem | null = null;
      // A booking that cannot be written must not keep closed time from being read.
      for (const step of [() => this.write(google), () => this.read(google)]) {
        try {
          await step();
        } catch (error) {
          console.error("calendar sync failed", error);
          problem = error instanceof AccessLost ? "access_lost" : "failed";
        }
      }
      this.storage.sql.exec(
        "UPDATE calendar_connection SET problem = ?, synced_at = CASE WHEN ? IS NULL THEN ? ELSE synced_at END",
        problem,
        problem,
        this.now(),
      );
      if (this.connection()) await this.storage.setAlarm(this.now() + SYNC_EVERY_MS);
    } while (this.again);
  }

  private async write(google: GoogleCalendar): Promise<void> {
    const links = this.links();
    for (const { booking, calendarId, version, startsAt, endsAt } of this.engine.unsyncedBookings(links)) {
      const target = booking.status === "confirmed" ? links[booking.staffId] : undefined;
      if (calendarId && calendarId !== target) await google.remove(calendarId, booking.bookingId);
      if (target) {
        await google.write(target, {
          bookingId: booking.bookingId,
          title: `${booking.menuName} ${booking.name} 様`,
          description: `電話：${booking.phone}\n電話予約で入りました。変更と取り消しは、予約の管理画面でしてください。`,
          startsAt,
          endsAt,
        });
      }
      this.engine.markSynced(booking.bookingId, target ?? null, version);
    }
  }

  private async read(google: GoogleCalendar): Promise<void> {
    const config = this.engine.getConfig();
    if (!config) return;
    const links = Object.entries(this.links());
    const from = this.now() - DAY_MS;
    const to = this.now() + (config.maxDaysAhead + 2) * DAY_MS;
    const calendars = new Map(
      [...new Set(links.map(([, id]) => id))].map((id) => [id, google.busy(id, from, to, config.timeZone)]),
    );
    const readings = await Promise.all(links.map(async ([staffId, id]) => [staffId, await calendars.get(id)!] as const));
    const current = this.links();
    for (const [staffId, periods] of readings) {
      // The link may have changed while Google was answering.
      if (current[staffId]) this.engine.setCalendarBlocks(staffId, periods);
    }
    this.lastRead = this.now();
  }

  private google(): GoogleCalendar | null {
    const token = this.connection()?.refresh_token;
    if (!token) return null;
    if (this.client?.token !== token) this.client = { token, google: new GoogleCalendar(token, this.env) };
    return this.client.google;
  }

  private connection(): ConnectionRow | null {
    return this.storage.sql.exec<ConnectionRow>("SELECT * FROM calendar_connection").toArray()[0] ?? null;
  }

  private links(): Record<string, string> {
    const rows = this.storage.sql
      .exec<{ staff_id: string; calendar_id: string }>("SELECT staff_id, calendar_id FROM calendar_links")
      .toArray();
    return Object.fromEntries(rows.map((row) => [row.staff_id, row.calendar_id]));
  }
}
