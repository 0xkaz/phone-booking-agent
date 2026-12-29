import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { BookingEngine } from "../src/booking/engine";
import type { ShopConfig } from "../src/booking/config";
import type { CallLine, HangUpReason } from "../src/call/line";
import { CallLog } from "../src/call/log";
import { CallSession } from "../src/call/session";
import { noticeOf } from "../src/call/notice";
import { BookingTools, type CallChange } from "../src/call/tools";
import { Clock, TUESDAY, sampleShop, unwrap } from "./sample";

class FakeLine implements CallLine {
  readonly kind = "fake";
  // The phone network's format, to show that a session does not depend on the browser's.
  readonly input = { encoding: "mulaw", sampleRate: 8000 } as const;
  readonly output = { encoding: "mulaw", sampleRate: 8000 } as const;
  events: string[] = [];
  reported: CallChange[] = [];
  endedWith: HangUpReason | null = null;
  constructor(readonly callerNumber: string | null) {}
  play(output: number, audio: Uint8Array) {
    this.events.push(`play ${output} ${new TextDecoder().decode(audio)}`);
  }
  finish(output: number) {
    this.events.push(`finish ${output}`);
  }
  clear(output: number) {
    this.events.push(`clear ${output}`);
  }
  report(changes: CallChange[]) {
    this.reported = changes;
  }
  hangUp(reason: HangUpReason) {
    this.endedWith = reason;
  }
}

type Json = Record<string, any>;

/** A session on real storage, with the test playing the part of Omnio. */
function withCall(
  test: (call: {
    session: CallSession;
    line: FakeLine;
    engine: BookingEngine;
    log: CallLog;
    tools: BookingTools;
    /** What the session sent to Omnio. */
    sent: (Json | string)[];
    say(message: Json): void;
    use(name: string, args: Json): Promise<Json>;
  }) => Promise<void>,
  { callerNumber = null, changes = {} }: { callerNumber?: string | null; changes?: Partial<ShopConfig> } = {},
) {
  return runInDurableObject(env.SHOP.get(env.SHOP.newUniqueId()), async (_shop, state) => {
    const clock = new Clock();
    const now = () => clock.now;
    const engine = new BookingEngine(state.storage, now);
    const config = { ...sampleShop, ...changes };
    unwrap(engine.configure(config));
    const log = new CallLog(state.storage, now);
    log.start("call", "fake", callerNumber);
    const line = new FakeLine(callerNumber);

    const { 0: ours, 1: omnio } = new WebSocketPair();
    ours.binaryType = "arraybuffer";
    ours.accept();
    omnio.accept();
    const sent: (Json | string)[] = [];
    ours.addEventListener("message", ({ data }) => {
      sent.push(typeof data === "string" ? (JSON.parse(data) as Json) : new TextDecoder().decode(data as ArrayBuffer));
    });
    const say = (message: Json) => ours.send(JSON.stringify(message));

    const tools = new BookingTools(engine, log, "call", callerNumber);
    const session = new CallSession({
      callId: "call",
      config,
      line,
      omnio,
      tools,
      log,
      onEnd: () => engine.releaseHold("call"),
    });
    session.start();
    say({ type: "interaction_ready", interaction_id: "i1" });
    await vi.waitFor(() => expect(log.list(1)[0]!.interactionId).toBe("i1"));

    let calls = 0;
    const use = async (name: string, args: Json) => {
      const call_id = `t${calls++}`;
      say({ type: "tool_call", call_id, name, arguments: JSON.stringify(args) });
      return vi.waitFor(() => {
        const answer = sent.find((m) => typeof m === "object" && m.type === "tool_result" && m.call_id === call_id);
        if (!answer) throw new Error(`no answer to ${name}`);
        return answer as Json;
      });
    };
    await test({ session, line, engine, log, tools, sent, say, use });
    session.callerHungUp();
  });
}

const who = { name: "ヤマダ ハナコ", phone: "090-0000-0001" };
const at = (time: string) => `${TUESDAY}T${time}`;

it("opens the conversation in the line's own audio format", () =>
  withCall(async ({ sent }) => {
    const create = sent[0] as Json;
    expect(create).toMatchObject({
      type: "create",
      input_audio_format: "mulaw",
      output_sample_rate: 8000,
      initial_language: "ja",
      max_duration_ms: 600_000,
    });
    expect(create.opening.text).toContain("Sample Salon");
    expect(create.opening.text).toContain("AI");
    expect(create.opening.text).toContain("記録");
    expect(create.instructions).toContain("- Monday: closed");
  }));

it("books, moves and cancels through the tools", () =>
  withCall(async ({ use, engine }) => {
    const openings = await use("find_openings", { menu_id: "cut", from_date: TUESDAY, near_time: "15:00" });
    expect(JSON.parse(openings.result)[0].starts_at).toBe(`${at("15:00")} (Tuesday)`);
    expect((await use("hold_slot", { menu_id: "cut", starts_at: at("15:00") })).result).toContain("held_not_booked_yet");
    expect((await use("confirm_booking", who)).result).toContain('"status":"confirmed"');
    expect(unwrap(engine.listBookings(TUESDAY, TUESDAY))).toMatchObject([{ startsAt: at("15:00"), phone: "09000000001" }]);

    await use("change_booking", { current_starts_at: at("15:00"), new_starts_at: at("16:00") });
    expect(unwrap(engine.listBookings(TUESDAY, TUESDAY))).toMatchObject([{ startsAt: at("16:00") }]);
    await use("cancel_booking", { starts_at: at("16:00") });
    expect(unwrap(engine.listBookings(TUESDAY, TUESDAY))).toEqual([]);
  }));

it("reports to the line what has come of the call", () =>
  withCall(async ({ use, line }) => {
    await use("hold_slot", { menu_id: "cut", starts_at: at("15:00") });
    expect(line.reported).toEqual([]);
    await use("confirm_booking", who);
    expect(line.reported).toMatchObject([{ kind: "booked", booking: { startsAt: at("15:00") } }]);
    await use("cancel_booking", { starts_at: at("15:00") });
    expect(line.reported).toEqual([]);
  }));

it("does not touch a booking the caller has not been matched to", () =>
  withCall(async ({ use, engine }) => {
    const hold = unwrap(engine.hold({ callId: "earlier", menuId: "cut", startsAt: at("10:00") }));
    unwrap(engine.confirm({ holdId: hold.holdId, ...who }));
    expect((await use("cancel_booking", { starts_at: at("10:00") })).error).toContain("find_booking");
    const miss = await use("find_booking", { ...who, name: "タナカ", starts_at: at("10:00") });
    expect(miss.error).not.toContain("ヤマダ");
    await use("find_booking", { ...who, starts_at: at("10:00") });
    expect((await use("cancel_booking", { starts_at: at("10:00") })).result).toContain("cancelled");
  }));

it("uses the caller's number when the line knows it", () =>
  withCall(
    async ({ use, sent }) => {
      expect((sent[0] as Json).instructions).toContain("09000000009");
      await use("hold_slot", { menu_id: "cut", starts_at: at("10:00") });
      expect((await use("confirm_booking", { name: who.name })).result).toContain("09000000009");
    },
    { callerNumber: "09000000009" },
  ));

it("answers a malformed tool call instead of failing", () =>
  withCall(async ({ use }) => {
    expect((await use("hold_slot", { menu_id: 5 })).error).toBeTruthy();
    expect((await use("no_such_tool", {})).error).toBeTruthy();
  }));

it("passes sound both ways and stops it when the caller interrupts", () =>
  withCall(async ({ session, line, sent, say, log }) => {
    session.audio(new TextEncoder().encode("mic").buffer);
    say({ type: "agent_output_start", output_index: 0 });
    say({ type: "agent_output_audio", output_index: 0, audio: btoa("hello") });
    say({ type: "agent_output_text_end", output_index: 0, text: "[slowly] Hello there" });
    say({ type: "agent_output_end", output_index: 0 });
    say({ type: "agent_output_cancel", output_index: 0, cause: "user" });
    await vi.waitFor(() => expect(line.events).toEqual(["play 0 hello", "finish 0", "clear 0"]));
    session.played(0, 0.4, true);
    say({ type: "agent_output_heard", output_index: 0, text: "[slowly] Hello" });
    say({ type: "user_input", text: "Wait" });
    await vi.waitFor(() => expect(log.entries("call").map((e) => e.text)).toEqual(["Hello", "Wait"]));
    expect(sent).toContain("mic");
    expect(sent).toContainEqual({ type: "position", output_index: 0, played_s: 0.4, done: true });
  }));

it("hangs up only after the goodbye was heard", () =>
  withCall(async ({ session, line, say, log }) => {
    say({ type: "agent_output_start", output_index: 3 });
    say({ type: "tool_call", call_id: "bye", name: "hang_up", arguments: "{}" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(line.endedWith).toBeNull();
    session.played(3, 1, true);
    expect(line.endedWith).toBe("completed");
    expect(log.list(1)[0]!.endReason).toBe("completed");
  }));

it("stays on the line when the caller speaks during the goodbye", () =>
  withCall(async ({ session, line, say, sent }) => {
    say({ type: "agent_output_start", output_index: 3 });
    say({ type: "tool_call", call_id: "bye", name: "hang_up", arguments: "{}" });
    say({ type: "agent_output_cancel", output_index: 3, cause: "user" });
    await vi.waitFor(() =>
      expect(sent).toContainEqual(expect.objectContaining({ call_id: "bye", error: expect.any(String) })),
    );
    session.played(3, 0.2, true);
    expect(line.endedWith).toBeNull();
  }));

it("frees an unconfirmed hold and tells the line when Omnio fails", () =>
  withCall(async ({ use, say, line, engine }) => {
    await use("hold_slot", { menu_id: "perm", starts_at: at("10:00") });
    say({ type: "error", error_type: "server_error", error_message: "x" });
    await vi.waitFor(() => expect(line.endedWith).toBe("failed"));
    expect(engine.hold({ callId: "other", menuId: "perm", startsAt: at("10:00") }).ok).toBe(true);
  }));

it("reports reaching the time limit as such", () =>
  withCall(async ({ say, line }) => {
    say({ type: "interaction_ended", reason: "max_duration" });
    await vi.waitFor(() => expect(line.endedWith).toBe("time_limit"));
  }));

it("knows the shop's answers, and leaves a message for the rest", () =>
  withCall(async ({ sent, use, log }) => {
    expect((sent[0] as Json).instructions).toContain("店の前に 2 台分あります。");
    expect((await use("leave_message", { phone: "12", summary: "着付けの相談" })).error).toContain("phone number");
    await use("leave_message", { name: "ヤマダ ハナコ", phone: "090-0000-0001", summary: "着付けの相談" });
    expect(log.messages(10)).toMatchObject([
      { callId: "call", name: "ヤマダ ハナコ", phone: "09000000001", summary: "着付けの相談", doneAt: null },
    ]);
  }));

it("tells the shop what came of a call, once per booking", () =>
  withCall(async ({ use, tools }) => {
    const notice = () => noticeOf(sampleShop, tools.changes, "#calls/call");
    await use("find_openings", { menu_id: "cut", from_date: TUESDAY });
    expect(notice()).toBeNull();

    await use("hold_slot", { menu_id: "cut", starts_at: at("15:00") });
    await use("confirm_booking", who);
    await use("change_booking", { current_starts_at: at("15:00"), new_starts_at: at("16:00") });
    await use("leave_message", { phone: "090-0000-0001", summary: "着付けの相談" });
    expect(notice()).toMatchObject({
      title: "Sample Salon",
      body: "新しい予約：1月12日（火）16:00 Cut、ヤマダ ハナコ 様、担当 Aoki\n折り返し：着付けの相談",
      hash: "#calls/call",
    });

    await use("cancel_booking", { starts_at: at("16:00") });
    expect(notice()!.body).toBe("折り返し：着付けの相談");
  }));
