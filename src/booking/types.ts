import type { Phase } from "./config";

/**
 * Dates and times in requests and results are on the shop's clock:
 * "YYYY-MM-DD" and "YYYY-MM-DDTHH:mm".
 */

export type ErrorCode =
  | "not_configured"
  | "invalid_config"
  | "invalid_input"
  | "invalid_name"
  | "invalid_phone"
  | "unknown_menu"
  | "unknown_staff"
  | "too_soon"
  | "too_far_ahead"
  | "closed_day"
  /** Starts before opening, or would not end before closing. */
  | "outside_hours"
  /** The shop is open, but nobody who could do it works then. */
  | "staff_off"
  | "slot_unavailable"
  | "hold_expired"
  /** Deliberately says nothing about which detail was wrong. */
  | "booking_not_matched"
  | "too_many_attempts"
  | "booking_not_found"
  | "booking_cancelled"
  | "booking_started";

/** The shop itself is not bound by the notice that callers must give, and can correct a visit until it ends. */
export type Requester = "caller" | "shop";

export type Result<T> = { ok: true; value: T } | { ok: false; error: ErrorCode; detail?: string };

export interface OpeningsQuery {
  menuId: string;
  staffId?: string;
  fromDate: string;
  /** Defaults to fromDate. At most 31 days are searched. */
  toDate?: string;
  /** "HH:mm". Openings of a day are ordered by how close they are to it. */
  near?: string;
  limit?: number;
  /** The call that is asking. Its own hold does not count as taken. */
  callId?: string;
  /** The booking to be moved. It does not count as taken either. */
  bookingId?: string;
}

export interface Opening {
  startsAt: string;
  endsAt: string;
  staff: { id: string; name: string }[];
}

export interface HoldRequest {
  callId: string;
  menuId: string;
  startsAt: string;
  /** Omitted: the engine picks someone who is free. */
  staffId?: string;
}

export interface Hold {
  holdId: string;
  menuName: string;
  staffId: string;
  staffName: string;
  startsAt: string;
  endsAt: string;
  expiresInSeconds: number;
}

export interface ConfirmRequest {
  holdId: string;
  /** Reading of the name, in kana. */
  name: string;
  phone: string;
}

export interface LookupRequest {
  callId: string;
  name: string;
  phone: string;
  startsAt: string;
}

/**
 * Booking ids are unguessable. A caller gets one only from confirm, from lookup
 * or as the account that made the booking, so holding one is the proof of a match.
 */
export interface ChangeRequest {
  bookingId: string;
  startsAt?: string;
  menuId?: string;
  /** Omitted: keeps a requested staff member. null: anyone. */
  staffId?: string | null;
}

export interface Booking {
  bookingId: string;
  status: "confirmed" | "cancelled";
  menuId: string;
  menuName: string;
  staffId: string;
  staffName: string;
  /** Whether the customer asked for this staff member. */
  staffRequested: boolean;
  startsAt: string;
  endsAt: string;
  name: string;
  phone: string;
  phases: Phase[];
}

export interface NewBlock {
  /** null: the whole shop. */
  staffId: string | null;
  startsAt: string;
  endsAt: string;
}

export interface Block extends NewBlock {
  blockId: string;
  /** Read from a staff member's calendar, so it can only be changed there. */
  fromCalendar: boolean;
}

/** A booking that its calendar does not show as it is now. */
export interface UnsyncedBooking {
  booking: Booking;
  /** Where it was written before. */
  calendarId: string | null;
  version: number;
  startsAt: number;
  endsAt: number;
}
