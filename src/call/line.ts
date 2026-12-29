import type { CallChange } from "./tools";

export interface AudioFormat {
  encoding: "pcm_s16le" | "mulaw";
  sampleRate: 8000 | 16000 | 24000;
}

export type HangUpReason =
  | "completed"
  | "time_limit"
  /** The shop has used up its calls for today. */
  | "call_limit"
  /** The caller's account has used up its calls for today. */
  | "account_limit"
  | "failed";

/**
 * How a caller is connected: a browser page now, a phone network later. A line
 * carries sound and knows who is calling; everything said on it is decided by
 * CallSession. Speech is numbered by output, so one can be stopped alone.
 */
export interface CallLine {
  readonly kind: string;
  readonly input: AudioFormat;
  readonly output: AudioFormat;
  /** null when the line cannot tell. */
  readonly callerNumber: string | null;
  play(output: number, audio: Uint8Array): void;
  /** No more audio will follow for this output. */
  finish(output: number): void;
  /** The caller interrupted: drop what has not been heard yet. */
  clear(output: number): void;
  /** Everything that has come of the call so far, for lines that can show it. */
  report(changes: CallChange[]): void;
  hangUp(reason: HangUpReason): void;
}

/** What a line reports back. */
export interface LineEvents {
  audio(chunk: ArrayBuffer): void;
  /** How much of an output the caller has heard; `done` is sent once, also after clear. */
  played(output: number, seconds: number, done: boolean): void;
  callerHungUp(): void;
}
