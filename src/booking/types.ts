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
  | "slot_unavailable"
  | "hold_expired"
  /** Deliberately says nothing about which detail was wrong. */
  | "booking_not_matched"
  | "too_many_attempts"
  | "booking_not_found"
  | "booking_cancelled"
  | "booking_started";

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
 * Booking ids are unguessable and are handed out only by confirm and lookup,
 * so holding one is the proof that the caller was matched to the booking.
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
