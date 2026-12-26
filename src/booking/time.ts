export const SLOT_MINUTES = 30;
export const SLOT_MS = SLOT_MINUTES * 60_000;
export const DAY_MINUTES = 24 * 60;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, found);
  }
  return found;
}

export function isTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock time at `epoch`, expressed as if it were UTC. */
function wallClock(epoch: number, timeZone: string): number {
  const part: Record<string, number> = {};
  for (const { type, value } of formatter(timeZone).formatToParts(epoch)) {
    part[type] = Number(value);
  }
  return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!);
}

/** Epoch milliseconds to "YYYY-MM-DDTHH:mm" on the shop's clock. */
export function toLocal(epoch: number, timeZone: string): string {
  return new Date(wallClock(epoch, timeZone)).toISOString().slice(0, 16);
}

export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** "HH:mm" to minutes after midnight. "24:00" is accepted as the end of a day. */
export function parseTime(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= DAY_MINUTES ? minutes : null;
}

/** A shop-local date and minute of day to epoch milliseconds; null if that time does not exist. */
export function toEpoch(date: string, minute: number, timeZone: string): number | null {
  const wanted = Date.parse(`${date}T00:00:00Z`) + minute * 60_000;
  // The second pass corrects the offset when the first guess crosses a clock change.
  let epoch = wanted;
  for (let pass = 0; pass < 2; pass++) epoch = wanted - (wallClock(epoch, timeZone) - epoch);
  return wallClock(epoch, timeZone) === wanted ? epoch : null;
}

export interface LocalMoment {
  date: string;
  minute: number;
  epoch: number;
}

/** Parses "YYYY-MM-DDTHH:mm" on the shop's clock. */
export function parseLocal(value: string, timeZone: string): LocalMoment | null {
  const [date = "", time = "", ...rest] = value.split("T");
  const minute = parseTime(time);
  if (rest.length > 0 || !isDate(date) || minute === null || minute === DAY_MINUTES) return null;
  const epoch = toEpoch(date, minute, timeZone);
  return epoch === null ? null : { date, minute, epoch };
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}
