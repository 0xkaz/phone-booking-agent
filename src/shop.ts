import { DurableObject } from "cloudflare:workers";
import type { ShopConfig } from "./booking/config";
import { BookingEngine } from "./booking/engine";
import { toEpoch, toLocal } from "./booking/time";
import type {
  ChangeRequest,
  ConfirmRequest,
  HoldRequest,
  LookupRequest,
  NewBlock,
  OpeningsQuery,
} from "./booking/types";
import { CallLog } from "./call/log";
import { CallSession } from "./call/session";
import { BookingTools } from "./call/tools";
import { WebLine } from "./call/web-line";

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

  /** Applies the first config of a new shop and returns the one in use. */
  open(initialConfig: ShopConfig): ShopConfig {
    const existing = this.engine.getConfig();
    if (existing) return existing;
    const configured = this.engine.configure(initialConfig);
    if (!configured.ok) throw new Error(`initial config: ${configured.detail}`);
    return initialConfig;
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
  listCalls(limit: number) {
    return this.log.list(limit);
  }
  getTranscript(callId: string) {
    return this.log.entries(callId);
  }

  /** Answers a call from the browser page. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response(null, { status: 426 });
    const { 0: page, 1: socket } = new WebSocketPair();
    socket.binaryType = "arraybuffer";
    socket.accept();
    this.ctx.waitUntil(this.answer(new WebLine(socket)));
    return new Response(null, { status: 101, webSocket: page });
  }

  private async answer(line: WebLine): Promise<void> {
    const config = this.engine.getConfig();
    if (!config) return line.hangUp("failed");
    const today = toEpoch(toLocal(Date.now(), config.timeZone).slice(0, 10), 0, config.timeZone);
    if (this.log.countSince(today ?? 0) >= config.maxCallsPerDay) return line.hangUp("call_limit");

    const callId = crypto.randomUUID();
    this.log.start(callId, line.kind, line.callerNumber);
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
    const session = new CallSession({
      callId,
      config,
      line,
      omnio,
      tools: new BookingTools(this.engine, callId, line.callerNumber),
      log: this.log,
      onEnd: () => this.engine.releaseHold(callId),
    });
    session.start();
    line.listen(session);
  }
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
