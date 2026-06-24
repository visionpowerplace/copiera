import { BaseAdapter } from "./brokerAdapter.js";
import { SymbolMap } from "../core/symbolMap.js";
import type { AccountInfo, OrderRequest, OrderResult, Position } from "../core/types.js";
import { logger } from "../core/logger.js";

/**
 * NinjaTrader 8 adapter.
 *
 * NinjaTrader has no cloud API. Integration uses the Automated Trading Interface
 * (ATI), which runs on the machine hosting NT8. Two common channels:
 *
 *  - ATI command file / OIF: write OIF lines that NT8 picks up. Simple, robust.
 *  - ATI socket (port 36973 by default with NTDirect / a small bridge add-on):
 *    send `PLACE`/`CLOSEPOSITION` commands and read order-state callbacks.
 *
 * Because NT8 is local, the web service talks to a thin bridge process on the
 * trader's machine (or VPS) over an authenticated tunnel. This skeleton models
 * the socket-command shape; point `bridgeUrl` at your local bridge.
 *
 * ATI command reference (abridged): PLACE;ACCOUNT;INSTRUMENT;ACTION;QTY;TYPE;...
 */
export interface NinjaTraderConfig {
  accountId: string;
  /** NT8 account name as shown in the platform, e.g. "Sim101" or "APEX-12345". */
  ntAccountName: string;
  /** URL of your local bridge that relays to the ATI socket. */
  bridgeUrl: string; // e.g. "http://127.0.0.1:8088"
  symbols?: SymbolMap;
}

export class NinjaTraderAdapter extends BaseAdapter {
  readonly name = "ninjatrader";
  private cfg: NinjaTraderConfig;

  constructor(cfg: NinjaTraderConfig) {
    super(cfg.accountId, cfg.symbols ?? new SymbolMap());
    this.cfg = cfg;
  }

  async connect(): Promise<void> {
    // Ping the local bridge to confirm NT8 + ATI are up.
    try {
      const res = await fetch(`${this.cfg.bridgeUrl}/health`);
      if (!res.ok) throw new Error(`bridge health ${res.status}`);
      this.setConnected(true);
      logger.info("ninjatrader", `bridge reachable for ${this.cfg.ntAccountName}`);
    } catch (err) {
      throw new Error(`NinjaTrader bridge not reachable at ${this.cfg.bridgeUrl}: ${String(err)}`);
    }
    // Source side: the bridge should POST fill callbacks to this service, which
    // then calls this.emitTradeEvent(...). That wiring lives in your bridge.
  }

  async disconnect(): Promise<void> {
    this.setConnected(false);
  }

  async getAccountInfo(): Promise<AccountInfo> {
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
    return [];
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const native = this.symbols.nativize(order.symbol);
    // ATI PLACE command relayed through the bridge.
    const command = [
      "PLACE",
      this.cfg.ntAccountName,
      native,
      order.side === "buy" ? "BUY" : "SELL",
      Math.round(order.quantity),
      order.orderType.toUpperCase(),
      order.price ?? "",
      "", // stop price
      "GTC",
      "", // OCO id
      order.clientOrderId,
    ].join(";");

    try {
      const res = await fetch(`${this.cfg.bridgeUrl}/ati`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: command,
      });
      if (!res.ok) {
        return { clientOrderId: order.clientOrderId, status: "rejected", filledQuantity: 0, reason: `bridge ${res.status}`, ts: Date.now() };
      }
      return { clientOrderId: order.clientOrderId, brokerOrderId: order.clientOrderId, status: "accepted", filledQuantity: 0, ts: Date.now() };
    } catch (err) {
      return { clientOrderId: order.clientOrderId, status: "rejected", filledQuantity: 0, reason: String(err), ts: Date.now() };
    }
  }

  async closeBySourceRef(sourceRef: string): Promise<OrderResult> {
    const command = ["CLOSEPOSITION", this.cfg.ntAccountName, sourceRef].join(";");
    try {
      const res = await fetch(`${this.cfg.bridgeUrl}/ati`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: command,
      });
      return {
        clientOrderId: sourceRef,
        status: res.ok ? "accepted" : "rejected",
        filledQuantity: 0,
        reason: res.ok ? undefined : `bridge ${res.status}`,
        ts: Date.now(),
      };
    } catch (err) {
      return { clientOrderId: sourceRef, status: "rejected", filledQuantity: 0, reason: String(err), ts: Date.now() };
    }
  }
}
