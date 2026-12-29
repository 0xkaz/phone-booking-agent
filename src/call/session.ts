import type { ShopConfig } from "../booking/config";
import { greeting, instructions } from "./instructions";
import type { CallLine, HangUpReason, LineEvents } from "./line";
import type { CallLog } from "./log";
import { toolDefinitions, type BookingTools, type ToolOutcome } from "./tools";

const VOICE = "Aoi";
const READY_TIMEOUT_MS = 10_000;
const WRAP_UP_MS = 60_000;
/** Lines send sound all the time, muted or not, so a gap this long means the caller is gone. */
const LOST_LINE_MS = 20_000;

interface SessionOptions {
  callId: string;
  config: ShopConfig;
  line: CallLine;
  /** An open connection to Omnio that has not been configured yet. */
  omnio: WebSocket;
  tools: BookingTools;
  log: CallLog;
  /** Called once, when the call is over for whatever reason. */
  onEnd: () => void;
}

/** Fields of the Omnio messages used here. */
interface OmnioMessage {
  type: string;
  interaction_id: string;
  output_index: number;
  audio: string;
  text: string;
  call_id: string;
  name: string;
  arguments: string;
  reason: string;
  error_type: string;
  error_message: string;
}

/** One conversation between a caller and Omnio, whatever line the caller is on. */
export class CallSession implements LineEvents {
  private ready = false;
  private ended = false;
  private readonly timers: ReturnType<typeof setTimeout>[] = [];
  private lostLine: ReturnType<typeof setTimeout> | null = null;
  /** Outputs the caller has not heard to the end. */
  private readonly playing = new Set<number>();
  private readonly logged = new Map<number, number>();
  /** Set while the goodbye finishes playing. */
  private hangUpCall: string | null = null;

  constructor(private readonly options: SessionOptions) {}

  start(): void {
    const { callId, config, line, omnio } = this.options;
    omnio.addEventListener("message", ({ data }) => {
      if (typeof data === "string") this.receive(JSON.parse(data) as OmnioMessage);
    });
    omnio.addEventListener("close", () => this.end("failed"));
    omnio.addEventListener("error", () => this.end("failed"));

    this.send({
      type: "create",
      model: "omnio-v1",
      voice: VOICE,
      instructions: instructions(config, line.callerNumber),
      opening: { mode: "agent", text: greeting(config) },
      tools: toolDefinitions(config, line.callerNumber),
      timezone: config.timeZone,
      initial_language: "ja",
      single_language: true,
      recognition_context: {
        general: [{ key: "topic", value: `Booking by phone at ${config.name}` }],
        terms: [config.name, ...config.menus.map((m) => m.name), ...config.staff.map((s) => s.name)],
      },
      input_audio_format: line.input.encoding,
      input_sample_rate: line.input.sampleRate,
      output_audio_format: line.output.encoding,
      output_sample_rate: line.output.sampleRate,
      system_events_enabled: true,
      max_duration_ms: config.maxCallMinutes * 60_000,
      client_reference_id: callId,
    });
    this.timers.push(
      setTimeout(() => {
        if (!this.ready) this.end("failed");
      }, READY_TIMEOUT_MS),
    );
  }

  audio(chunk: ArrayBuffer): void {
    this.watchLine();
    if (this.ready && !this.ended) this.options.omnio.send(chunk);
  }

  played(output: number, seconds: number, done: boolean): void {
    if (!this.playing.has(output)) return;
    this.send({ type: "position", output_index: output, played_s: seconds, done });
    if (!done) return;
    this.playing.delete(output);
    if (this.hangUpCall && this.playing.size === 0) this.finishCall();
  }

  callerHungUp(): void {
    this.end("caller_hung_up");
  }

  private watchLine(): void {
    clearTimeout(this.lostLine);
    if (!this.ended) this.lostLine = setTimeout(() => this.end("caller_hung_up"), LOST_LINE_MS);
  }

  private receive(message: OmnioMessage): void {
    if (this.ended) return;
    const { callId, config, line, log } = this.options;
    const output = message.output_index;
    switch (message.type) {
      case "interaction_ready":
        this.ready = true;
        this.watchLine();
        log.connected(callId, message.interaction_id);
        this.timers.push(
          setTimeout(() => {
            this.send({
              type: "event",
              source: "system",
              content:
                "The call ends in one minute. Tell the caller, finish what can be finished, and leave a message for the shop about the rest.",
            });
          }, config.maxCallMinutes * 60_000 - WRAP_UP_MS),
        );
        break;
      case "agent_output_start":
        this.playing.add(output);
        break;
      case "agent_output_audio":
        if (message.audio) line.play(output, decodeBase64(message.audio));
        break;
      case "agent_output_text_end":
        this.logged.set(output, log.add(callId, "agent", withoutCues(message.text)));
        break;
      case "agent_output_end":
        line.finish(output);
        break;
      case "agent_output_cancel":
        line.clear(output);
        if (this.hangUpCall) {
          this.answer(this.hangUpCall, { error: "The caller spoke during the goodbye. Continue the conversation." });
          this.hangUpCall = null;
        }
        break;
      case "agent_output_heard": {
        const seq = this.logged.get(output);
        const heard = withoutCues(message.text);
        if (seq !== undefined) log.correct(callId, seq, heard);
        else if (heard) log.add(callId, "agent", heard);
        break;
      }
      case "user_input":
        log.add(callId, "caller", message.text);
        break;
      case "tool_call":
        void this.runTool(message);
        break;
      case "tool_cancel":
        // The page stopped reporting playback, so the goodbye cannot be waited for.
        if (message.call_id === this.hangUpCall) this.end("completed");
        break;
      case "message_rejected":
      case "event_rejected":
        console.warn("omnio rejected a message", callId, message.reason);
        break;
      case "error":
        console.error("omnio error", callId, message.error_type, message.error_message);
        this.end("failed");
        break;
      case "interaction_ended":
        console.log("omnio ended", callId, message.reason);
        this.end(message.reason === "max_duration" ? "time_limit" : "failed");
        break;
    }
  }

  private async runTool({ call_id, name, arguments: json }: OmnioMessage): Promise<void> {
    const { callId, line, tools, log } = this.options;
    if (name === "hang_up") {
      this.hangUpCall = call_id;
      if (this.playing.size === 0) this.finishCall();
      return;
    }
    let outcome: ToolOutcome;
    try {
      const args: unknown = JSON.parse(json || "{}");
      outcome = await tools.run(name, (args ?? {}) as Record<string, unknown>);
    } catch (error) {
      console.error("tool failed", callId, name, error);
      outcome = { error: "The booking system failed. Nothing was changed." };
    }
    if ("result" in outcome) line.report(tools.changes);
    // The caller may have hung up in the meantime. What was done stays on record.
    log.add(callId, "tool", `${name} ${json} -> ${"result" in outcome ? outcome.result : `error: ${outcome.error}`}`);
    this.answer(call_id, outcome);
  }

  /** The caller has heard everything, so the line can be closed. */
  private finishCall(): void {
    this.answer(this.hangUpCall!, { result: "ok" });
    this.end("completed");
  }

  private answer(toolCallId: string, outcome: ToolOutcome): void {
    this.send({ type: "tool_result", call_id: toolCallId, ...outcome });
  }

  private end(reason: HangUpReason | "caller_hung_up"): void {
    if (this.ended) return;
    this.send({ type: "stop" });
    this.ended = true;
    this.timers.forEach(clearTimeout);
    clearTimeout(this.lostLine);
    const { callId, line, log, omnio, onEnd } = this.options;
    log.end(callId, reason);
    if (reason !== "caller_hung_up") line.hangUp(reason);
    if (omnio.readyState === WebSocket.OPEN) omnio.close(1000);
    onEnd();
  }

  private send(message: Record<string, unknown>): void {
    const { omnio } = this.options;
    if (!this.ended && omnio.readyState === WebSocket.OPEN) omnio.send(JSON.stringify(message));
  }
}

/** Omnio marks how it speaks inside its text, as in "[slowly] 0, 9, 0". */
function withoutCues(text: string): string {
  return text.replace(/\[[a-z ]+\]\s*/g, "");
}

function decodeBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
