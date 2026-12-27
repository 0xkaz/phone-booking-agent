/** Ends of calls that were turned away at a limit, before the AI answered. */
export const REFUSALS = ["account_limit", "call_limit"] as const;
export type Refusal = (typeof REFUSALS)[number];

export interface CallRecord {
  callId: string;
  line: string;
  callerNumber: string | null;
  /** The Google account it was placed with, for calls from the browser. */
  account: string | null;
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
  interactionId: string | null;
}

export interface CallEntry {
  at: number;
  speaker: "caller" | "agent" | "tool";
  text: string;
}

/** Something the agent could not settle, for the shop to call back about. */
export interface Message {
  messageId: string;
  callId: string;
  name: string | null;
  phone: string;
  summary: string;
  createdAt: number;
  doneAt: number | null;
}
