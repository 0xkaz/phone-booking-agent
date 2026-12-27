import { DurableObject } from "cloudflare:workers";
import type { ShopConfig } from "./booking/config";
import { BookingEngine } from "./booking/engine";
import { toEpoch, toLocal } from "./booking/time";
import type {
  Booking,
  ChangeRequest,
  ConfirmRequest,
  HoldRequest,
  LookupRequest,
  NewBlock,
  OpeningsQuery,
  Result,
} from "./booking/types";
import { CallLog } from "./call/log";
import { noticeOf } from "./call/notice";
import { CallSession } from "./call/session";
import { BookingTools } from "./call/tools";
import { WebLine } from "./call/web-line";
import { notifyAdmins } from "./push";

export const CALLER_ACCOUNT = "X-Caller-Account";
export const CALLER_IS_ADMIN = "X-Caller-Is-Admin";

/**
 * One instance per shop: its bookings, its calls and their records. Engine
 * calls are synchronous, so simultaneous callers are served one at a time.
 */
export class Shop extends DurableObject<Env> {
  private readonly engine: BookingEngine;
  private readonly log: CallLog;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.engine = new BookingEngine(ctx.storage);
    this.log = new CallLog(ctx.storage);
  }

  /** Applies the first config of a new shop, or the parts an old one does not have yet, and returns the one in use. */
  open(initialConfig: ShopConfig): ShopConfig {
    if (!this.engine.adopt(initialConfig)) throw new Error("initial config is not valid");
    return this.engine.getConfig()!;
  }

  configure(config: ShopConfig) {
    return this.engine.configure(config);
  }
  getConfig() {
    return this.engine.getConfig();
  }
  findOpenings(query: OpeningsQuery) {
    return this.engine.findOpenings(query);
  }
  hold(request: HoldRequest) {
    return this.engine.hold(request);
  }
  confirm(request: ConfirmRequest) {
    return this.engine.confirm(request);
  }
  lookup(request: LookupRequest) {
    return this.engine.lookup(request);
  }
  change(request: ChangeRequest) {
    return this.engine.change(request);
  }
  cancel(bookingId: string) {
    return this.engine.cancel(bookingId);
  }
  listBookings(fromDate: string, toDate: string) {
    return this.engine.listBookings(fromDate, toDate);
  }
  addBlock(block: NewBlock) {
    return this.engine.addBlock(block);
  }
  removeBlock(blockId: string) {
    return this.engine.removeBlock(blockId);
  }
  /** A booking the shop enters itself. */
  addBooking(request: Omit<HoldRequest, "callId"> & Omit<ConfirmRequest, "holdId">): Result<Booking> {
    const callId = `staff-${crypto.randomUUID()}`;
    const hold = this.engine.hold({ ...request, callId });
    if (!hold.ok) return hold;
    const booking = this.engine.confirm({ ...request, holdId: hold.value.holdId });
    this.engine.releaseHold(callId);
    return booking;
  }
  getDay(date: string) {
    const bookings = this.engine.listBookings(date, date);
    const blocks = this.engine.listBlocks(date);
    return bookings.ok && blocks.ok ? { bookings: bookings.value, blocks: blocks.value } : null;
  }
  listCalls(limit: number) {
    return this.log.list(limit).map((call) => ({ ...call, ...this.resultsOf(call.callId) }));
  }
  getCall(callId: string) {
    const call = this.log.get(callId);
    if (!call) return null;
    return { ...call, ...this.resultsOf(callId), entries: this.log.entries(callId) };
  }
  private resultsOf(callId: string) {
    return { bookings: this.engine.bookingsOfCall(callId), messages: this.log.messagesOfCall(callId) };
  }
  listMessages(limit: number) {
    return this.log.messages(limit);
  }
  setMessageDone(messageId: string, done: boolean) {
    this.log.setMessageDone(messageId, done);
  }

  /** How many more calls the account can place today. */
  callsLeft(account: string): number {
    const config = this.engine.getConfig();
    if (!config) return 0;
    return Math.max(0, config.maxCallsPerAccount - this.log.countOfAccountSince(account, startOfToday(config)));
  }

  /** Answers a call from the browser page. The Worker has checked who is calling and says so in the headers. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response(null, { status: 426 });
    const account = request.headers.get(CALLER_ACCOUNT);
    if (!account) return new Response(null, { status: 401 });
    const unlimited = request.headers.get(CALLER_IS_ADMIN) === "yes";
    const { 0: page, 1: socket } = new WebSocketPair();
    socket.binaryType = "arraybuffer";
    socket.accept();
    this.ctx.waitUntil(this.answer(new WebLine(socket, account), unlimited));
    return new Response(null, { status: 101, webSocket: page });
  }

  private async answer(line: WebLine, unlimited: boolean): Promise<void> {
    const config = this.engine.getConfig();
    if (!config) return line.hangUp("failed");
    if (this.log.countSince(startOfToday(config)) >= config.maxCallsPerDay) return line.hangUp("call_limit");
    if (!unlimited && this.callsLeft(line.account) === 0) return line.hangUp("account_limit");

    const callId = crypto.randomUUID();
    this.log.start(callId, line.kind, line.callerNumber, line.account);
    let omnio: WebSocket;
    try {
      omnio = await connectOmnio(this.env);
    } catch (error) {
      console.error("could not reach omnio", callId, error);
      this.log.end(callId, "failed");
      return line.hangUp("failed");
    }
    if (!line.open) {
      // The caller gave up while Omnio was connecting.
      omnio.close(1000);
      this.log.end(callId, "caller_hung_up");
      return;
    }
    const tools = new BookingTools(this.engine, this.log, callId, line.callerNumber);
    const session = new CallSession({
      callId,
      config,
      line,
      omnio,
      tools,
      log: this.log,
      onEnd: () => {
        this.engine.releaseHold(callId);
        const notice = noticeOf(config, callId, tools.changes);
        if (notice) this.ctx.waitUntil(notifyAdmins(notice, this.env));
      },
    });
    session.start();
    line.listen(session);
  }
}

function startOfToday(config: ShopConfig): number {
  return toEpoch(toLocal(Date.now(), config.timeZone).slice(0, 10), 0, config.timeZone) ?? 0;
}

async function connectOmnio(env: Env): Promise<WebSocket> {
  if (!env.SONIOX_API_KEY) throw new Error("SONIOX_API_KEY is not set");
  const response = await fetch(env.OMNIO_URL, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${env.SONIOX_API_KEY}` },
  });
  const socket = response.webSocket;
  if (!socket) throw new Error(`no WebSocket, status ${response.status}`);
  socket.binaryType = "arraybuffer";
  socket.accept();
  return socket;
}
