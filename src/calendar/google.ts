import { toEpoch } from "../booking/time";
import { oauthClient } from "../oauth";

/** The parts of the Google Calendar API that the sync uses. */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/calendar/v3";
const TIMEOUT_MS = 8_000;

/** Marks events written by this service, so that they are not read back as other plans. */
const BOOKING_PROPERTY = "phoneBookingId";

export interface Calendar {
  id: string;
  name: string;
}

export interface BookingEvent {
  bookingId: string;
  title: string;
  description: string;
  startsAt: number;
  endsAt: number;
}

export interface Period {
  startsAt: number;
  endsAt: number;
}

interface ApiEvent {
  id: string;
  status?: string;
  transparency?: string;
  eventType?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  extendedProperties?: { private?: Record<string, string> };
}

export class GoogleError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(`google answered ${status}: ${detail.slice(0, 300)}`);
  }
}

/** The owner withdrew access, it expired, or it was given to another OAuth client. Only connecting again helps. */
export class AccessLost extends Error {}

export class GoogleCalendar {
  private access: { token: string; until: number } | null = null;

  constructor(
    private readonly refreshToken: string,
    private readonly env: Env,
  ) {}

  /** Calendars that this account can write to. */
  async calendars(): Promise<Calendar[]> {
    const found = await this.pages<{ id: string; summary: string; summaryOverride?: string }>(
      "/users/me/calendarList",
      { minAccessRole: "writer", maxResults: "250" },
    );
    return found.map((c) => ({ id: c.id, name: c.summaryOverride ?? c.summary }));
  }

  /** When the calendar's owner is busy with something other than bookings from this service. */
  async busy(calendarId: string, from: number, to: number, timeZone: string): Promise<Period[]> {
    const events = await this.pages<ApiEvent>(`/calendars/${encodeURIComponent(calendarId)}/events`, {
      timeMin: new Date(from).toISOString(),
      timeMax: new Date(to).toISOString(),
      singleEvents: "true",
      maxResults: "2500",
      fields: "nextPageToken,items(id,status,transparency,eventType,start,end,extendedProperties/private)",
    });
    return events.flatMap((event) => {
      if (event.status === "cancelled" || event.transparency === "transparent") return [];
      if (event.eventType === "workingLocation") return [];
      if (event.id === eventId(event.extendedProperties?.private?.[BOOKING_PROPERTY] ?? "")) return [];
      const startsAt = epochOf(event.start, timeZone);
      const endsAt = epochOf(event.end, timeZone);
      return startsAt !== null && endsAt !== null && endsAt > startsAt ? [{ startsAt, endsAt }] : [];
    });
  }

  /** Writes a booking. Repeating it, or writing one that was deleted by hand, leaves one event. */
  async write(calendarId: string, event: BookingEvent): Promise<void> {
    const events = `/calendars/${encodeURIComponent(calendarId)}/events`;
    const id = eventId(event.bookingId);
    const body = {
      id,
      status: "confirmed",
      summary: event.title,
      description: event.description,
      start: { dateTime: new Date(event.startsAt).toISOString() },
      end: { dateTime: new Date(event.endsAt).toISOString() },
      extendedProperties: { private: { [BOOKING_PROPERTY]: event.bookingId } },
    };
    try {
      await this.call("POST", events, body);
    } catch (error) {
      if (!(error instanceof GoogleError && error.status === 409)) throw error;
      await this.call("PUT", `${events}/${id}`, body);
    }
  }

  async remove(calendarId: string, bookingId: string): Promise<void> {
    try {
      await this.call("DELETE", `/calendars/${encodeURIComponent(calendarId)}/events/${eventId(bookingId)}`);
    } catch (error) {
      if (!(error instanceof GoogleError && [404, 410].includes(error.status))) throw error;
    }
  }

  async revoke(): Promise<void> {
    await fetch(REVOKE_URL, { method: "POST", body: new URLSearchParams({ token: this.refreshToken }) });
  }

  private async pages<T>(path: string, query: Record<string, string>): Promise<T[]> {
    const items: T[] = [];
    let pageToken: string | undefined;
    do {
      const search = new URLSearchParams(pageToken ? { ...query, pageToken } : query);
      const page = (await this.call("GET", `${path}?${search}`)) as { items?: T[]; nextPageToken?: string };
      items.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return items;
  }

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await this.token()}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) this.access = null;
    if (!response.ok) throw new GoogleError(response.status, await response.text());
    return response.status === 204 ? null : response.json();
  }

  private async token(): Promise<string> {
    if (this.access && this.access.until > Date.now()) return this.access.token;
    const client = await oauthClient(this.env);
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: this.refreshToken,
        client_id: client.id,
        client_secret: client.secret,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = await response.text();
      if (/invalid_grant|unauthorized_client/.test(detail)) throw new AccessLost(`google refused the access: ${detail.slice(0, 300)}`);
      throw new GoogleError(response.status, detail);
    }
    const { access_token, expires_in } = await response.json<{ access_token: string; expires_in: number }>();
    this.access = { token: access_token, until: Date.now() + (expires_in - 60) * 1000 };
    return access_token;
  }
}

/** Google accepts letters a to v and digits, which a UUID without its hyphens is made of. */
const eventId = (bookingId: string) => bookingId.replaceAll("-", "");

function epochOf(time: ApiEvent["start"], timeZone: string): number | null {
  if (time?.dateTime) return Date.parse(time.dateTime);
  return time?.date ? toEpoch(time.date, 0, timeZone) : null;
}
