import type { ShopConfig } from "../booking/config";
import type { BookingEngine } from "../booking/engine";
import { weekday } from "../booking/time";
import { normalizeName, normalizePhone } from "../booking/customer";
import type { Booking, ErrorCode, Result } from "../booking/types";
import type { CallLog } from "./log";

/** What the agent is told when a request is refused, and what to do next. */
const REFUSALS: Partial<Record<ErrorCode, string>> = {
  invalid_input: "A date or time was not in the expected format. Correct it and call again.",
  invalid_name: "The name must be its reading in katakana. Ask how the name is read if you are not sure.",
  invalid_phone: "That is not a complete Japanese phone number. Ask for it again.",
  unknown_menu: "The shop does not have that menu.",
  unknown_staff: "That staff member does not do this menu. Offer someone else.",
  too_soon: "That time has passed or is too close to now. Offer a later time.",
  too_far_ahead: "Bookings are not open for that date yet. Offer an earlier date.",
  closed_day: "The shop is closed that day. Look for openings on other days.",
  outside_hours:
    "That is outside opening hours, or the menu would not end before closing. Look for openings again and offer other times.",
  staff_off: "Nobody who can do it works at that time. Look for openings again and offer other times.",
  slot_unavailable: "That time is not free. Look for openings again and offer other times.",
  hold_expired: "No time is being held any more. Hold the time again before confirming.",
  booking_not_matched:
    "No booking matches the phone number, name and time together. Say only that it could not be found, without saying which detail was wrong. Check the details once more.",
  too_many_attempts:
    "The booking could not be identified and no more attempts are allowed in this call. Offer to leave a message for the shop with leave_message.",
  booking_cancelled: "That booking is already cancelled.",
  booking_started: "That booking has already started, so it cannot be changed here.",
};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Outcome of a tool call as Omnio expects it: exactly one of the two, as text. */
export type ToolOutcome = { result: string } | { error: string };

/** Something a call left behind for the shop to know about. */
export type CallChange =
  | { kind: "booked" | "changed" | "cancelled"; booking: Booking }
  | { kind: "message"; summary: string };

/** The booking tools as one call sees them. The agent never handles booking ids. */
export class BookingTools {
  private holdId: string | null = null;
  /** Bookings this caller made or was matched to. Only these can be changed. */
  private readonly known = new Map<string, Booking>();
  private readonly changed = new Map<string, CallChange>();

  constructor(
    private readonly engine: BookingEngine,
    private readonly log: CallLog,
    private readonly callId: string,
    private readonly callerNumber: string | null,
    /** Runs before a booking is made or moved, to learn what was entered elsewhere since. */
    private readonly lastLook: () => Promise<void> = async () => {},
  ) {}

  /** What came of the call. A booking appears once, as it stands at the end. */
  get changes(): CallChange[] {
    return [...this.changed.values()];
  }

  async run(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    if (["hold_slot", "confirm_booking", "change_booking"].includes(name)) await this.lastLook();
    const text = (key: string) => (typeof args[key] === "string" && args[key] !== "" ? args[key] : undefined);
    switch (name) {
      case "find_openings": {
        const found = this.engine.findOpenings({
          callId: this.callId,
          menuId: text("menu_id") ?? "",
          staffId: text("staff_id"),
          fromDate: text("from_date") ?? "",
          toDate: text("to_date"),
          near: text("near_time"),
        });
        return outcome(found, (openings) =>
          openings.length === 0
            ? "Nothing is free in that period. Try other dates."
            : openings.map((o) => ({ starts_at: spoken(o.startsAt), staff: o.staff })),
        );
      }
      case "hold_slot": {
        const held = this.engine.hold({
          callId: this.callId,
          menuId: text("menu_id") ?? "",
          staffId: text("staff_id"),
          startsAt: text("starts_at") ?? "",
        });
        if (held.ok) this.holdId = held.value.holdId;
        return outcome(held, (hold) => ({
          held_not_booked_yet: true,
          menu: hold.menuName,
          staff: hold.staffName,
          starts_at: spoken(hold.startsAt),
          ends_at: spoken(hold.endsAt),
        }));
      }
      case "confirm_booking": {
        const confirmed = this.engine.confirm({
          holdId: this.holdId ?? "",
          name: text("name") ?? "",
          phone: text("phone") ?? this.callerNumber ?? "",
        });
        return this.remember(confirmed, "booked");
      }
      case "find_booking": {
        const matched = this.engine.lookup({
          callId: this.callId,
          name: text("name") ?? "",
          phone: text("phone") ?? this.callerNumber ?? "",
          startsAt: text("starts_at") ?? "",
        });
        return this.remember(matched);
      }
      case "change_booking": {
        const booking = this.pick(text("current_starts_at"));
        if (!booking) return NOT_KNOWN;
        const staffId = text("new_staff_id");
        return this.remember(
          this.engine.change({
            bookingId: booking.bookingId,
            startsAt: text("new_starts_at"),
            menuId: text("new_menu_id"),
            staffId: staffId === "anyone" ? null : staffId,
          }),
          "changed",
        );
      }
      case "cancel_booking": {
        const booking = this.pick(text("starts_at"));
        return booking ? this.remember(this.engine.cancel(booking.bookingId), "cancelled") : NOT_KNOWN;
      }
      case "leave_message": {
        const phone = normalizePhone(text("phone") ?? this.callerNumber ?? "");
        if (!phone) return { error: REFUSALS.invalid_phone! };
        const summary = text("summary");
        if (!summary) return { error: "Say in summary what the caller wants." };
        const name = text("name");
        this.log.leaveMessage(this.callId, name ? (normalizeName(name) ?? name.slice(0, 60)) : null, phone, summary.slice(0, 1000));
        this.changed.set(crypto.randomUUID(), { kind: "message", summary });
        return { result: "The message was left. The shop will call back; do not promise when." };
      }
      default:
        return { error: `There is no tool named ${name}.` };
    }
  }

  private remember(result: Result<Booking>, kind?: "booked" | "changed" | "cancelled"): ToolOutcome {
    if (result.ok) {
      const { bookingId } = result.value;
      this.known.set(bookingId, result.value);
      const madeInThisCall = this.changed.get(bookingId)?.kind === "booked";
      if (kind === "cancelled" && madeInThisCall) this.changed.delete(bookingId);
      else if (kind) this.changed.set(bookingId, { kind: madeInThisCall ? "booked" : kind, booking: result.value });
    }
    return outcome(result, (b) => ({
      status: b.status,
      menu: b.menuName,
      staff: b.staffName,
      starts_at: spoken(b.startsAt),
      ends_at: spoken(b.endsAt),
      name: b.name,
      phone: b.phone,
    }));
  }

  private pick(startsAt: string | undefined): Booking | undefined {
    const matches = [...this.known.values()].filter((b) => b.startsAt === startsAt && b.status === "confirmed");
    return matches.length === 1 ? matches[0] : undefined;
  }
}

const NOT_KNOWN: ToolOutcome = {
  error:
    "This call has not identified exactly one booking at that time. Use find_booking first; if it was already found, leave a message for the shop with leave_message.",
};

function outcome<T>(result: Result<T>, describe: (value: T) => unknown): ToolOutcome {
  if (!result.ok) {
    return { error: REFUSALS[result.error] ?? "The booking system could not do that. Offer to leave a message with leave_message." };
  }
  const described = describe(result.value);
  return { result: typeof described === "string" ? described : JSON.stringify(described) };
}

/** Adds the weekday, so the agent does not have to work it out. */
function spoken(local: string): string {
  return `${local} (${WEEKDAYS[weekday(local.slice(0, 10))]})`;
}

export function toolDefinitions(config: ShopConfig, callerNumber: string | null) {
  const date = (description: string) => ({ type: "string", description: `${description}, YYYY-MM-DD` });
  const moment = (description: string) => ({ type: "string", description: `${description}, YYYY-MM-DDTHH:mm` });
  const menu = { type: "string", enum: config.menus.map((m) => m.id) };
  const staffIds = config.staff.map((s) => s.id);
  const staff = { type: "string", enum: staffIds, description: "Only when the caller asks for this person" };
  const who = {
    name: { type: "string", description: "Reading of the caller's name in katakana, family name first, e.g. ヤマダ ハナコ" },
    phone: { type: "string", description: "Phone number, digits only, every digit the caller said: 11 digits if it starts with 050, 060, 070, 080 or 090, otherwise 10" },
  };
  const whoRequired = callerNumber ? ["name"] : ["name", "phone"];
  const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
    type: "function",
    name,
    description,
    parameters: { type: "object", properties, required },
    timeout_seconds: 15,
  });
  return [
    tool(
      "find_openings",
      "Find free start times for a menu. Returns up to 5, closest to near_time first. Searches at most 31 days.",
      {
        menu_id: menu,
        staff_id: staff,
        from_date: date("First day to search"),
        to_date: date("Last day to search; leave out for one day"),
        near_time: { type: "string", description: "Time of day the caller prefers, HH:mm" },
      },
      ["menu_id", "from_date"],
    ),
    tool(
      "hold_slot",
      "Reserve a time for a few minutes while you read the details back. This is not a booking yet. A new hold replaces the previous one.",
      { menu_id: menu, staff_id: staff, starts_at: moment("Start time") },
      ["menu_id", "starts_at"],
    ),
    tool(
      "confirm_booking",
      "Book the held time. Call only after you read everything back and the caller clearly said yes.",
      who,
      whoRequired,
    ),
    tool(
      "find_booking",
      "Find the caller's existing booking. Needs the name, phone number and start time it was booked with.",
      { ...who, starts_at: moment("Start time of the booking") },
      [...whoRequired, "starts_at"],
    ),
    tool(
      "change_booking",
      "Move a booking found with find_booking to another time, menu or staff member. Leave out what stays the same. Call only after the caller clearly said yes to the new details.",
      {
        current_starts_at: moment("Current start time"),
        new_starts_at: moment("New start time"),
        new_menu_id: menu,
        new_staff_id: { type: "string", enum: [...staffIds, "anyone"] },
      },
      ["current_starts_at"],
    ),
    tool(
      "cancel_booking",
      "Cancel a booking found with find_booking. Call only after the caller clearly said yes to cancelling it.",
      { starts_at: moment("Start time of the booking") },
      ["starts_at"],
    ),
    tool(
      "leave_message",
      "Ask the shop to call back about something you cannot settle. Call it once per matter, after the caller agrees.",
      {
        name: who.name,
        phone: who.phone,
        summary: {
          type: "string",
          description: "What the caller wants, in one or two Japanese sentences that staff can act on without hearing the call",
        },
      },
      callerNumber ? ["summary"] : ["phone", "summary"],
    ),
    {
      ...tool("hang_up", "End the call. Say goodbye first, then call this.", {}, []),
      timeout_seconds: 30,
    },
  ];
}
