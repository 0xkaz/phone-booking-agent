import { DurableObject } from "cloudflare:workers";
import { BookingEngine } from "./booking/engine";
import type { ShopConfig } from "./booking/config";
import type {
  ChangeRequest,
  ConfirmRequest,
  HoldRequest,
  LookupRequest,
  NewBlock,
  OpeningsQuery,
} from "./booking/types";

/**
 * One instance per shop. Every engine call is synchronous, so requests from
 * simultaneous phone calls are applied one at a time.
 */
export class Shop extends DurableObject<Env> {
  private readonly engine: BookingEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.engine = new BookingEngine(ctx.storage);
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
}
