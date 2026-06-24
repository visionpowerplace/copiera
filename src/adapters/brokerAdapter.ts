import type {
  AccountInfo,
  OrderRequest,
  OrderResult,
  Position,
  TradeEvent,
} from "../core/types.js";
import type { SymbolMap } from "../core/symbolMap.js";

export type TradeEventHandler = (event: TradeEvent) => void;
export type ConnectionHandler = (connected: boolean) => void;

/**
 * The contract every broker/platform integration fulfils.
 *
 * SOURCE responsibilities: connect, then translate native fills/position
 * changes into normalized TradeEvents and emit them via onTradeEvent.
 *
 * DESTINATION responsibilities: accept normalized OrderRequests, translate to
 * native API calls, place them, and return a normalized OrderResult.
 *
 * An adapter instance can act as source, destination, or both.
 */
export interface BrokerAdapter {
  /** Unique adapter/broker name, e.g. "tradovate", "mt5", "ninjatrader". */
  readonly name: string;
  /** The account this adapter instance is bound to. */
  readonly accountId: string;
  /** Symbol translation for this broker. */
  readonly symbols: SymbolMap;

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;

  /** Account metadata used for equity-based sizing and the dashboard. */
  getAccountInfo(): Promise<AccountInfo>;
  getPositions(): Promise<Position[]>;

  /** Destination side: place a (already-sized, already-canonical) order. */
  placeOrder(order: OrderRequest): Promise<OrderResult>;
  /** Destination side: flatten a position we previously opened from a source. */
  closeBySourceRef(sourceRef: string): Promise<OrderResult>;

  /** Source side: subscribe to normalized trade events. */
  onTradeEvent(handler: TradeEventHandler): void;
  /** Subscribe to connection up/down transitions. */
  onConnectionChange(handler: ConnectionHandler): void;
}

/** Convenience base class handling the boilerplate every adapter shares. */
export abstract class BaseAdapter implements BrokerAdapter {
  abstract readonly name: string;
  readonly accountId: string;
  readonly symbols: SymbolMap;

  protected connected = false;
  private tradeHandlers: TradeEventHandler[] = [];
  private connHandlers: ConnectionHandler[] = [];

  constructor(accountId: string, symbols: SymbolMap) {
    this.accountId = accountId;
    this.symbols = symbols;
  }

  abstract connect(): Promise<void>;
  abstract disconnect(): Promise<void>;
  abstract getAccountInfo(): Promise<AccountInfo>;
  abstract getPositions(): Promise<Position[]>;
  abstract placeOrder(order: OrderRequest): Promise<OrderResult>;
  abstract closeBySourceRef(sourceRef: string): Promise<OrderResult>;

  isConnected(): boolean {
    return this.connected;
  }

  onTradeEvent(handler: TradeEventHandler): void {
    this.tradeHandlers.push(handler);
  }

  onConnectionChange(handler: ConnectionHandler): void {
    this.connHandlers.push(handler);
  }

  /** Adapters call this to publish a normalized event to the engine. */
  protected emitTradeEvent(event: TradeEvent): void {
    for (const h of this.tradeHandlers) h(event);
  }

  protected setConnected(value: boolean): void {
    if (this.connected !== value) {
      this.connected = value;
      for (const h of this.connHandlers) h(value);
    }
  }
}
