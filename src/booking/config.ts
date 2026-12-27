import { DAY_MINUTES, SLOT_MINUTES, isDate, isTimeZone, parseTime } from "./time";

export interface OpenPeriod {
  /** 0 is Sunday. */
  weekday: number;
  /** "HH:mm", on a slot boundary. */
  open: string;
  close: string;
}

/** While a "wait" phase runs, the staff member is free and the customer is still in the shop. */
export interface Phase {
  kind: "active" | "wait";
  slots: number;
}

export interface Staff {
  id: string;
  name: string;
  /** Omitted: works whenever the shop is open. */
  hours?: OpenPeriod[];
}

export interface Menu {
  id: string;
  name: string;
  phases: Phase[];
  /** Omitted: every staff member can do it. */
  staffIds?: string[];
}

/** An answer the shop gives to a common question. */
export interface Question {
  question: string;
  answer: string;
}

export interface ShopConfig {
  name: string;
  /** The shop's own number, shown when a call cannot be answered. */
  phone: string;
  timeZone: string;
  hours: OpenPeriod[];
  closedDates: string[];
  staff: Staff[];
  menus: Menu[];
  questions: Question[];
  /** Lets another customer be served during a "wait" phase. */
  allowOverlap: boolean;
  /** How long a held slot stays reserved without being confirmed. */
  holdMinutes: number;
  minLeadMinutes: number;
  maxDaysAhead: number;
  /** Calls are billed by the minute, so both of these cap the cost. */
  maxCallMinutes: number;
  maxCallsPerDay: number;
  /** Calls one Google account can place from the call page in a day. Admins are not limited. */
  maxCallsPerAccount: number;
}

const MAX_CONFIG_LENGTH = 30_000;

/** Returns what is wrong with a config, or null when it is usable. */
export function configProblem(config: ShopConfig): string | null {
  if (!config.name.trim()) return "name is empty";
  if (!isTimeZone(config.timeZone)) return "timeZone is unknown";
  if (!config.closedDates.every(isDate)) return "closedDates has an invalid date";
  if (!(config.holdMinutes > 0)) return "holdMinutes must be positive";
  if (!(config.minLeadMinutes >= 0)) return "minLeadMinutes must not be negative";
  if (!Number.isInteger(config.maxDaysAhead) || config.maxDaysAhead < 0) {
    return "maxDaysAhead must be a whole number";
  }
  if (!(config.maxCallMinutes >= 1 && config.maxCallMinutes <= 60)) {
    return "maxCallMinutes must be between 1 and 60";
  }
  if (!Number.isInteger(config.maxCallsPerDay) || config.maxCallsPerDay < 0) {
    return "maxCallsPerDay must be a whole number";
  }
  if (!Number.isInteger(config.maxCallsPerAccount) || config.maxCallsPerAccount < 0) {
    return "maxCallsPerAccount must be a whole number";
  }
  if (!config.questions.every((q) => q.question.trim() && q.answer.trim())) {
    return "questions has an empty question or answer";
  }
  // The agent's instructions have a fixed size, and everything here goes into them.
  if (JSON.stringify(config).length > MAX_CONFIG_LENGTH) return "the settings are too long";
  if (![...config.staff, ...config.menus].every((item) => item.id && item.name.trim())) {
    return "a staff member or menu has no name";
  }
  const staffIds = new Set(config.staff.map((s) => s.id));
  if (staffIds.size !== config.staff.length) return "staff ids are not unique";
  if (new Set(config.menus.map((m) => m.id)).size !== config.menus.length) {
    return "menu ids are not unique";
  }
  for (const hours of [config.hours, ...config.staff.map((s) => s.hours ?? [])]) {
    if (!hours.every(isPeriod)) return "hours has an invalid period";
  }
  for (const menu of config.menus) {
    const { phases } = menu;
    if (!phases.every((p) => Number.isInteger(p.slots) && p.slots > 0)) {
      return `menu ${menu.id} has an invalid phase`;
    }
    if (phases[0]?.kind !== "active" || phases.at(-1)?.kind !== "active") {
      return `menu ${menu.id} must start and end with an active phase`;
    }
    if (menu.staffIds && !menu.staffIds.every((id) => staffIds.has(id))) {
      return `menu ${menu.id} names an unknown staff member`;
    }
  }
  return null;
}

function isPeriod(period: OpenPeriod): boolean {
  const open = parseTime(period.open);
  const close = parseTime(period.close);
  return (
    Number.isInteger(period.weekday) &&
    period.weekday >= 0 &&
    period.weekday <= 6 &&
    open !== null &&
    close !== null &&
    open < close &&
    close <= DAY_MINUTES &&
    open % SLOT_MINUTES === 0 &&
    close % SLOT_MINUTES === 0
  );
}
