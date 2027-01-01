import type { Booking } from "./types";

/** Digits of a Japanese phone number, or null if it cannot be one. */
export function normalizePhone(value: string): string | null {
  const compact = value.normalize("NFKC").replace(/[\s\-‐‑‒–—―−ー()]/g, "");
  const digits = compact.replace(/^\+81(0?)/, "0");
  // Mobile and IP phone numbers have 11 digits, others 10. 060 is a mobile prefix too, but also how Osaka numbers can begin.
  return /^0([5789]0\d{8}|60\d{7,8}|(?![5-9]0)\d{9})$/.test(digits) ? digits : null;
}

/**
 * The reading of a name in katakana, words separated by one space, or null.
 * Speech gives a sound, not a spelling, so names are stored and compared by
 * reading; kanji is refused and the agent has to ask for the reading.
 */
export function normalizeName(value: string): string | null {
  const name = value
    .normalize("NFKC")
    .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .trim()
    .replace(/[\s・]+/g, " ")
    .replace(/(?<=.) ?(サン|サマ|様)$/, "");
  return name.length <= 60 && /^[ァ-ヶー]+( [ァ-ヶー]+)*$/.test(name) ? name : null;
}

/** Whole names must match; a family name alone matches a full name that starts with it. */
export function sameName(a: string, b: string): boolean {
  if (a.replaceAll(" ", "") === b.replaceAll(" ", "")) return true;
  return (!a.includes(" ") && b.startsWith(`${a} `)) || (!b.includes(" ") && a.startsWith(`${b} `));
}

/** What a customer's own screen shows of a booking. */
export function customerView({ bookingId, startsAt, endsAt, menuName, staffName, name }: Booking) {
  return { bookingId, startsAt, endsAt, menuName, staffName, name };
}
