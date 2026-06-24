import { randomUUID } from "node:crypto";
import { BaseAdapter } from "./brokerAdapter.js";
import { SymbolMap } from "../core/symbolMap.js";
import type {
  AccountInfo,
  OrderRequest,
  OrderResult,
  Position,
  Side,
  TradeEvent,
} from "../core/types.js";

export interface SimulatedBrokerOptions {
  accountId: string;
  currency?: string;
  startingBalance?: number;
  symbols?: SymbolMap;
  /** Simulated round-trip latency in ms before an order "fills". */
  latencyMs?: number;
  /** 0..1 probability a placed order is rejected (to test failure paths). */
  rejectRate?: number;
  /** Price used to fill market orders when the request omits one. */
  defaultPrice?: number;
}

/**
 * A complete, deterministic broker simulation. As a SOURCE you drive it with
 * emitFill()/emitClose(); as a DESTINATION it accepts orders, books positions,
 * and reports account equity. This is the backbone of the automated tests and
 * the zero-config "demo" mode on the dashboard.
 */
export class SimulatedBroker extends BaseAdapter {
  readonly name = "simulated";
  private currency: string;
  private balance: number;
  private latencyMs: number;
  private rejectRate: number;
  private defaultPrice: number;
  private positions = new Map<string, Position>(); // keyed by sourceRef

  constructor(opts: SimulatedBrokerOptions) {
    super(opts.accountId, opts.symbols ?? new SymbolMap());
    this.currency = opts.currency ?? "USD";
    this.balance = opts.startingBalance ?? 100_000;
    this.latencyMs = opts.latencyMs ?? 0;
    this.rejectRate = opts.rejectRate ?? 0;
    this.defaultPrice = opts.defaultPrice ?? 1;
  }

  async connect(): Promise<void> {
    this.setConnected(true);
  }

  async disconnect(): Promise<void> {
    this.setConnected(false);
  }

  async getAccountInfo(): Promise<AccountInfo> {
    return {
      accountId: this.accountId,
      broker: this.name,
      currency: this.currency,
      balance: this.balance,
      equity: this.balance,
      connected: this.isConnected(),
    };
  }

  async getPositions(): Promise<Position[]> {
    return [...this.positions.values()];
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    if (this.latencyMs > 0) await delay(this.latencyMs);

    if (Math.random() < this.rejectRate) {
      return {
        clientOrderId: order.clientOrderId,
        status: "rejected",
        filledQuantity: 0,
        reason: "simulated rejection",
        ts: Date.now(),
      };
    }

    const fillPrice = order.price ?? this.defaultPrice;
    // Book (or add to) the destination position, keyed by the source ref so we
    // can flatten it later when the source closes.
    const existing = this.positions.get(order.originSourceRef);
    if (existing && existing.side === order.side) {
      const totalQty = existing.quantity + order.quantity;
      existing.avgPrice = (existing.avgPrice * existing.quantity + fillPrice * order.quantity) / totalQty;
      existing.quantity = totalQty;
    } else {
      this.positions.set(order.originSourceRef, {
        accountId: this.accountId,
        symbol: order.symbol,
        side: order.side,
        quantity: order.quantity,
        avgPrice: fillPrice,
        sourceRef: order.originSourceRef,
      });
    }

    return {
      clientOrderId: order.clientOrderId,
      brokerOrderId: `SIM-${randomUUID().slice(0, 8)}`,
      status: "filled",
      filledQuantity: order.quantity,
      avgFillPrice: fillPrice,
      ts: Date.now(),
    };
  }

  async closeBySourceRef(sourceRef: string): Promise<OrderResult> {
    if (this.latencyMs > 0) await delay(this.latencyMs);
    const pos = this.positions.get(sourceRef);
    if (!pos) {
      return {
        clientOrderId: randomUUID(),
        status: "rejected",
        filledQuantity: 0,
        reason: `no position for sourceRef ${sourceRef}`,
        ts: Date.now(),
      };
    }
    this.positions.delete(sourceRef);
    return {
      clientOrderId: randomUUID(),
      brokerOrderId: `SIM-${randomUUID().slice(0, 8)}`,
      status: "filled",
      filledQuantity: pos.quantity,
      avgFillPrice: pos.avgPrice,
      ts: Date.now(),
    };
  }

  // --- SOURCE-side test helpers -------------------------------------------

  /** Simulate a fill on this account that the engine should copy. */
  emitFill(params: {
    side: Side;
    symbol: string;
    quantity: number;
    price?: number;
    sourceRef?: string;
    stopLoss?: number;
    takeProfit?: number;
  }): string {
    const sourceRef = params.sourceRef ?? `pos-${randomUUID().slice(0, 8)}`;
    const event: TradeEvent = {
      eventId: randomUUID(),
      ts: Date.now(),
      accountId: this.accountId,
      type: "opened",
      side: params.side,
      symbol: this.symbols.canonicalize(params.symbol),
      quantity: params.quantity,
      orderType: params.price ? "limit" : "market",
      price: params.price,
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
      sourceRef,
    };
    this.emitTradeEvent(event);
    return sourceRef;
  }

  /** Simulate closing a previously opened position. */
  emitClose(sourceRef: string, symbol: string, side: Side, quantity: number): void {
    this.emitTradeEvent({
      eventId: randomUUID(),
      ts: Date.now(),
      accountId: this.accountId,
      type: "closed",
      side,
      symbol: this.symbols.canonicalize(symbol),
      quantity,
      orderType: "market",
      sourceRef,
    });
  }

  /** Adjust simulated equity for equity-based sizing tests. */
  setBalance(v: number): void {
    this.balance = v;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
