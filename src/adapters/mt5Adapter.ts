import { BaseAdapter } from "./brokerAdapter.js";
import { SymbolMap } from "../core/symbolMap.js";
import type { AccountInfo, OrderRequest, OrderResult, Position } from "../core/types.js";
import { logger } from "../core/logger.js";

/**
 * MetaTrader 5 adapter.
 *
 * IMPORTANT: MetaQuotes does NOT provide an official cloud REST API for placing
 * orders on arbitrary MT5 accounts. There are three realistic integration paths;
 * this skeleton targets path (A) because it is the only fully cloud-hosted one
 * and therefore the right fit for a web-hosted copier.
 *
 *  A) MetaApi.cloud  — a third-party cloud bridge with a REST + streaming SDK.
 *     Hosted, no local terminal needed. Paid. (Recommended for web hosting.)
 *  B) Local Python `MetaTrader5` package talking to a terminal you run on a VPS,
 *     exposed to this service over your own RPC. Self-hosted, free, but you must
 *     run a Windows VPS per terminal.
 *  C) A custom Expert Advisor (EA) bridge inside the terminal that POSTs fills to
 *     this service and receives orders over a socket/file channel.
 *
 * Fill in the MetaApi calls below (path A) OR replace the body with your RPC to
 * path B/C. Either way, the normalized contract for the engine is unchanged.
 */
export interface Mт5Config {
  accountId: string;
  /** MetaApi account id (path A) or your own terminal id (path B/C). */
  providerAccountId: string;
  /** MetaApi auth token (path A). Leave blank for self-hosted paths. */
  metaApiToken?: string;
  region?: string; // e.g. "new-york", "london"
  symbols?: SymbolMap;
}

export class Mt5Adapter extends BaseAdapter {
  readonly name = "mt5";
  private cfg: Mт5Config;

  constructor(cfg: Mт5Config) {
    super(cfg.accountId, cfg.symbols ?? new SymbolMap());
    this.cfg = cfg;
  }

  async connect(): Promise<void> {
    if (!this.cfg.metaApiToken) {
      throw new Error(
        "MT5 adapter needs a MetaApi token (path A) or a self-hosted RPC endpoint (path B/C). See file header.",
      );
    }
    // Path A sketch (pseudo — install metaapi.cloud-sdk and uncomment):
    //   const api = new MetaApi(this.cfg.metaApiToken);
    //   this.account = await api.metatraderAccountApi.getAccount(this.cfg.providerAccountId);
    //   this.connection = this.account.getStreamingConnection();
    //   await this.connection.connect();
    //   await this.connection.waitSynchronized();
    //   this.connection.addSynchronizationListener({
    //     onDealAdded: (id, deal) => this.emitTradeEvent(this.dealToEvent(deal)),
    //   });
    this.setConnected(true);
    logger.info("mt5", `connected ${this.accountId} (complete MetaApi wiring before live use)`);
  }

  async disconnect(): Promise<void> {
    this.setConnected(false);
  }

  async getAccountInfo(): Promise<AccountInfo> {
    // Path A: const i = this.connection.terminalState.accountInformation;
    return {
      accountId: this.accountId,
      broker: this.name,
      currency: "USD",
      balance: 0,
      equity: 0,
      connected: this.isConnected(),
    };
  }

  async getPositions(): Promise<Position[]> {
    // Path A: this.connection.terminalState.positions.map(...)
    return [];
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const native = this.symbols.nativize(order.symbol);
    // Path A:
    //   const r = order.side === "buy"
    //     ? await this.connection.createMarketBuyOrder(native, order.quantity, order.stopLoss, order.takeProfit)
    //     : await this.connection.createMarketSellOrder(native, order.quantity, order.stopLoss, order.takeProfit);
    //   return { clientOrderId: order.clientOrderId, brokerOrderId: r.orderId, status: "accepted", filledQuantity: 0, ts: Date.now() };
    logger.warn("mt5", `placeOrder stub: ${order.side} ${order.quantity} ${native} — wire MetaApi to go live`);
    return {
      clientOrderId: order.clientOrderId,
      status: "rejected",
      filledQuantity: 0,
      reason: "MT5 adapter not wired to a provider (see file header)",
      ts: Date.now(),
    };
  }

  async closeBySourceRef(sourceRef: string): Promise<OrderResult> {
    // Path A: await this.connection.closePositionBySymbol(...) or closePosition(positionId)
    return {
      clientOrderId: sourceRef,
      status: "rejected",
      filledQuantity: 0,
      reason: "MT5 adapter not wired to a provider (see file header)",
      ts: Date.now(),
    };
  }
}
