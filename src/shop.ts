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
import { CalendarSync } from "./calendar/sync";
import { CallLog } from "./call/log";
import { noticeOf } from "./call/notice";
import type { Refusal } from "./call/records";
import { CallSession } from "./call/session";
import { BookingTools, type CallChange } from "./call/tools";
import { WebLine } from "./call/web-line";
import { mailCustomers, type BookingMail } from "./mail";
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
  private readonly calendar: CalendarSync;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.engine = new BookingEngine(ctx.storage);
    this.log = new CallLog(ctx.storage);
    this.calendar = new CalendarSync(ctx.storage, this.engine, env);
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
    return this.synced(this.engine.confirm(request));
  }
  lookup(request: LookupRequest) {
    return this.engine.lookup(request);
  }
  async change(request: ChangeRequest) {
    await this.calendar.lastLook();
    const before = this.engine.getBooking(request.bookingId);
    const changed = this.synced(this.engine.change(request, "shop"));
    if (changed.ok && before && (["startsAt", "staffId", "menuId"] as const).some((k) => before[k] !== changed.value[k])) {
      this.tellCustomers([{ kind: "changed", booking: changed.value }], null);
    }
    return changed;
  }
  cancel(bookingId: string) {
    const before = this.engine.getBooking(bookingId);
    const cancelled = this.synced(this.engine.cancel(bookingId, "shop"));
    if (cancelled.ok && before?.status === "confirmed") {
      this.tellCustomers([{ kind: "cancelled", booking: cancelled.value }], null);
    }
    return cancelled;
  }
  /** Openings for the shop's own use. */
  openingsForShop(query: OpeningsQuery) {
    return this.engine.findOpenings(query, "shop");
  }
  strandedBy(config: ShopConfig) {
    return this.engine.strandedBy(config);
  }
  bookingsOfAccount(account: string): Booking[] {
    return this.engine.upcomingOfAccount(account);
  }
  /** Cancels a booking for the account that made it, and tells the shop. */
  cancelForAccount(account: string, bookingId: string): Result<Booking> {
    const own = this.engine.upcomingOfAccount(account).some((b) => b.bookingId === bookingId);
    if (!own) return { ok: false, error: "booking_not_found" };
    const cancelled = this.synced(this.engine.cancel(bookingId));
    const config = this.engine.getConfig();
    if (cancelled.ok && config) {
      const changes: CallChange[] = [{ kind: "cancelled", booking: cancelled.value }];
      this.tellCustomers(changes, account);
      const notice = noticeOf(config, changes, "#schedule");
      if (notice) this.ctx.waitUntil(notifyAdmins(notice, this.env));
    }
    return cancelled;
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
  async addBooking(
    request: Omit<HoldRequest, "callId"> & Omit<ConfirmRequest, "holdId">,
  ): Promise<Result<Booking>> {
    await this.calendar.lastLook();
    const callId = `staff-${crypto.randomUUID()}`;
    const hold = this.engine.hold({ ...request, callId }, "shop");
    if (!hold.ok) return hold;
    const booking = this.engine.confirm({ ...request, holdId: hold.value.holdId });
    this.engine.releaseHold(callId);
    return this.synced(booking);
  }
  /** Mails the account that made each booking or, when the shop entered it, the caller who changed it. */
  private tellCustomers(changes: CallChange[], caller: string | null): void {
    const config = this.engine.getConfig();
    const mails = changes.flatMap((change): BookingMail[] => {
      if (change.kind === "message") return [];
      const to = this.engine.accountOf(change.booking.bookingId) ?? caller;
      return to ? [{ to, kind: change.kind, booking: change.booking }] : [];
    });
    const shopId = this.ctx.id.name;
    if (config && shopId && mails.length > 0) this.ctx.waitUntil(mailCustomers(mails, shopId, config, this.env));
  }

  /** Brings the calendars up to date after a booking has changed, without waiting for it. */
  private synced<T>(result: Result<T>): Result<T> {
    if (result.ok) this.ctx.waitUntil(this.calendar.sync());
    return result;
  }

  connectCalendar(email: string, refreshToken: string) {
    return this.calendar.connect(email, refreshToken);
  }
  disconnectCalendar() {
    return this.calendar.disconnect();
  }
  /** The connection and the calendars to choose from, or null when not connected. */
  async getCalendar() {
    if (!this.calendar.status()) return null;
    const calendars = await this.calendar.calendars().catch((error: unknown) => {
      console.error("could not list calendars", error);
      return [];
    });
    const status = this.calendar.status();
    return status && { ...status, calendars };
  }
  async linkCalendars(links: unknown): Promise<Result<null>> {
    const staff = this.engine.getConfig()?.staff ?? [];
    const chosen = Object.entries(links ?? {}).filter(([, id]) => id !== "");
    const known = new Set((await this.calendar.calendars()).map((c) => c.id));
    if (!chosen.every(([staffId, id]) => staff.some((s) => s.id === staffId) && known.has(id as string))) {
      return { ok: false, error: "invalid_input" };
    }
    await this.calendar.link(Object.fromEntries(chosen) as Record<string, string>);
    return { ok: true, value: null };
  }
  async syncCalendar() {
    await this.calendar.sync();
    return this.calendar.status();
  }
  override async alarm(): Promise<void> {
    await this.calendar.sync();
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
    const refuse = (reason: Refusal) => {
      this.log.refuse(line.kind, line.account, reason);
      line.hangUp(reason);
    };
    if (this.log.countSince(startOfToday(config)) >= config.maxCallsPerDay) return refuse("call_limit");
    if (!unlimited && this.callsLeft(line.account) === 0) return refuse("account_limit");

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
    const tools = new BookingTools(this.engine, this.log, callId, line.callerNumber, () =>
      this.calendar.lastLook(),
    );
    const session = new CallSession({
      callId,
      config,
      line,
      omnio,
      tools,
      log: this.log,
      onEnd: () => {
        this.engine.releaseHold(callId);
        if (tools.changes.length > 0) this.ctx.waitUntil(this.calendar.sync());
        this.tellCustomers(tools.changes, line.account);
        const notice = noticeOf(config, tools.changes, `#calls/${callId}`);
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
  const key = await env.SHARED_SONIOX_API_KEY.get();
  const response = await fetch(env.OMNIO_URL, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${key}` },
  });
  const socket = response.webSocket;
  if (!socket) throw new Error(`no WebSocket, status ${response.status}`);
  socket.binaryType = "arraybuffer";
  socket.accept();
  return socket;
}
