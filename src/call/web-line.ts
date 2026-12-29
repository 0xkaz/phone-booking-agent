import { customerView } from "../booking/customer";
import type { AudioFormat, CallLine, HangUpReason, LineEvents } from "./line";
import type { CallChange } from "./tools";

/**
 * A call from the browser page.
 *
 * Page to server: microphone audio as binary, and JSON
 *   {type:"played", output, seconds, done} and {type:"hangup"}.
 * Server to page: speech as binary with the output number in the first four
 *   bytes (little endian), and JSON {type:"finish"|"clear", output},
 *   {type:"result", changes} with all that has come of the call so far, and
 *   {type:"ended", reason}.
 */
export class WebLine implements CallLine {
  readonly kind = "web";
  readonly input: AudioFormat = { encoding: "pcm_s16le", sampleRate: 16000 };
  readonly output: AudioFormat = { encoding: "pcm_s16le", sampleRate: 24000 };
  readonly callerNumber = null;

  constructor(
    private readonly socket: WebSocket,
    /** The Google account the caller signed in with. */
    readonly account: string,
  ) {}

  get open(): boolean {
    return this.socket.readyState === WebSocket.OPEN;
  }

  listen(events: LineEvents): void {
    this.socket.addEventListener("message", ({ data }) => {
      if (data instanceof ArrayBuffer) {
        events.audio(data);
        return;
      }
      const message = parse(data);
      if (message?.type === "hangup") events.callerHungUp();
      if (
        message?.type === "played" &&
        Number.isInteger(message.output) &&
        typeof message.seconds === "number" &&
        message.seconds >= 0
      ) {
        events.played(message.output as number, message.seconds, message.done === true);
      }
    });
    this.socket.addEventListener("close", () => events.callerHungUp());
    this.socket.addEventListener("error", () => events.callerHungUp());
  }

  play(output: number, audio: Uint8Array): void {
    const packet = new Uint8Array(4 + audio.length);
    new DataView(packet.buffer).setUint32(0, output, true);
    packet.set(audio, 4);
    this.send(packet);
  }

  finish(output: number): void {
    this.send(JSON.stringify({ type: "finish", output }));
  }

  clear(output: number): void {
    this.send(JSON.stringify({ type: "clear", output }));
  }

  report(changes: CallChange[]): void {
    const shown = changes.map((c) => (c.kind === "message" ? c : { kind: c.kind, booking: customerView(c.booking) }));
    this.send(JSON.stringify({ type: "result", changes: shown }));
  }

  hangUp(reason: HangUpReason): void {
    this.send(JSON.stringify({ type: "ended", reason }));
    if (this.open) this.socket.close(1000, reason);
  }

  private send(data: string | Uint8Array): void {
    if (this.open) this.socket.send(data);
  }
}

function parse(data: unknown): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(String(data));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
