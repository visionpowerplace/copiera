import { BaseAdapter } from "./brokerAdapter.js";
import { SymbolMap } from "../core/symbolMap.js";
import type {
  AccountInfo,
  OrderRequest,
  OrderResult,
  Position,
  TradeEvent,
} from "../core/types.js";
import { logger } from "../core/logger.js";

/**
 * Tradovate adapter (futures).
 *
 * STATUS: API-accurate skeleton. The endpoints, auth flow, and message shapes
 * below match Tradovate's public API, but this has NOT been run against a live
 * account from this build. Wire in your credentials, test on the DEMO
 * environment first, then flip `live: true`.
 *
 * Docs: https://api.tradovate.com/  (REST)  and  wss://*.tradovateapi.com/v1/websocket
 *
 * Auth: POST /auth/accessTokenRequest with { name, password, appId, appVersion,
 *   cid, sec }. Returns an accessToken + an md (market-data) token.
 * Realtime: open a WebSocket, send the access token frame, then `user/syncrequest`
 *   to receive fills/positions; Tradovate frames are newline-delimited with a
 *   single-letter prefix ('o' open, 'a' array of messages, 'h' heartbeat).
 */
export interface TradovateConfig {
  accountId: string;
  /** Tradovate account spec id (numeric) used on order payloads. */
  accountSpec: string;
  accountIdNumeric: number;
  credentials: {
    name: string;
    password: string;
    appId: string;
    appVersion: string;
    cid: string;
    sec: string;
  };
  live?: boolean; // false => demo.tradovateapi.com
  symbols?: SymbolMap;
}

const HOST = (live?: boolean) =>
  live ? "https://live.tradovateapi.com/v1" : "https://demo.tradovateapi.com/v1";
const WS = (live?: boolean) =>
  live ? "wss://live.tradovateapi.com/v1/websocket" : "wss://demo.tradovateapi.com/v1/websocket";

export class TradovateAdapter extends BaseAdapter {
  readonly name = "tradovate";
  private cfg: TradovateConfig;
  private accessToken?: string;
  private ws?: WebSocket;
  private positionsByRef = new Map<string, Position>();

  constructor(cfg: TradovateConfig) {
    super(cfg.accountId, cfg.symbols ?? new SymbolMap());
    this.cfg = cfg;
  }

  async connect(): Promise<void> {
    const res = await fetch(`${HOST(this.cfg.live)}/auth/accessTokenRequest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(this.cfg.credentials),
    });
    if (!res.ok) throw new Error(`Tradovate auth failed: ${res.status} ${await res.text()}`);
    const json = (await res.json()) as { accessToken?: string; errorText?: string };
    if (!json.accessToken) throw new Error(`Tradovate auth: ${json.errorText ?? "no token"}`);
    this.accessToken = json.accessToken;

    await this.openRealtime();
    this.setConnected(true);
    logger.info("tradovate", `connected (${this.cfg.live ? "LIVE" : "demo"}) account ${this.accountId}`);
  }

  /**
   * Opens the user-sync WebSocket. Tradovate's framing is custom (text frames
   * prefixed by a type char). This wires the structure; complete the frame
   * parsing against your account's payloads on the demo env.
   */
  private async openRealtime(): Promise<void> {
    const ws = new WebSocket(WS(this.cfg.live));
    this.ws = ws;
    ws.addEventListener("open", () => {
      // First frame must authorize, then request user sync.
      ws.send(`authorize\n0\n\n${this.accessToken}`);
      ws.send(`user/syncrequest\n1\n\n${JSON.stringify({ users: [this.cfg.accountIdNumeric] })}`);
    });
    ws.addEventListener("message", (ev) => this.onWsFrame(String(ev.data)));
    ws.addEventListener("close", () => this.setConnected(false));
    ws.addEventListener("error", (e) => logger.error("tradovate", "ws error", String(e)));
  }

  /**
   * TODO(complete on demo): parse 'a'-prefixed frames into fill/position
   * entities and translate executionReports into normalized TradeEvents.
   * The structure below shows exactly where that translation belongs.
   */
  private onWsFrame(raw: string): void {
    const kind = raw[0];
    if (kind === "h") return; // heartbeat
    if (kind === "a") {
      // raw.slice(1) is a JSON array of { e, i, d } messages.
      // For each execution report `d` that represents a fill, build a TradeEvent:
      //
      //   this.emitTradeEvent({
      //     eventId: String(d.id),
      //     ts: Date.parse(d.timestamp),
      //     accountId: this.accountId,
      //     type: d.action === "Liquidation" || isClose ? "closed" : "opened",
      //     side: d.action === "Buy" ? "buy" : "sell",
      //     symbol: this.symbols.canonicalize(d.contractSymbol),
      //     quantity: d.qty,
      //     orderType: "market",
      //     sourceRef: String(d.positionId),
      //   });
    }
  }

  async disconnect(): Promise<void> {
    this.ws?.close();
    this.setConnected(false);
  }

  private authHeaders() {
    if (!this.accessToken) throw new Error("Tradovate not connected");
    return { "Content-Type": "application/json", Authorization: `Bearer ${this.accessToken}` };
  }

  async getAccountInfo(): Promise<AccountInfo> {
    const res = await fetch(`${HOST(this.cfg.live)}/cashBalance/getCashBalanceSnapshot`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({ accountId: this.cfg.accountIdNumeric }),
    });
    const snap = (await res.json().catch(() => ({}))) as { totalCashValue?: number; netLiq?: number };
    return {
      accountId: this.accountId,
      broker: this.name,
      currency: "USD",
      balance: snap.totalCashValue ?? 0,
      equity: snap.netLiq ?? snap.totalCashValue ?? 0,
      connected: this.isConnected(),
    };
  }

  async getPositions(): Promise<Position[]> {
    return [...this.positionsByRef.values()];
  }

  /** Places a futures order via /order/placeorder. */
  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const native = this.symbols.nativize(order.symbol);
    const payload = {
      accountSpec: this.cfg.accountSpec,
      accountId: this.cfg.accountIdNumeric,
      action: order.side === "buy" ? "Buy" : "Sell",
      symbol: native,
      orderQty: Math.round(order.quantity), // futures are whole contracts
      orderType: order.orderType === "market" ? "Market" : "Limit",
      price: order.price,
      isAutomated: true,
    };
    const res = await fetch(`${HOST(this.cfg.live)}/order/placeorder`, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as { orderId?: number; failureReason?: string };

    if (!res.ok || json.failureReason) {
      return {
        clientOrderId: order.clientOrderId,
        status: "rejected",
        filledQuantity: 0,
        reason: json.failureReason ?? `HTTP ${res.status}`,
        ts: Date.now(),
      };
    }

    this.positionsByRef.set(order.originSourceRef, {
      accountId: this.accountId,
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      avgPrice: order.price ?? 0,
      sourceRef: order.originSourceRef,
    });

    return {
      clientOrderId: order.clientOrderId,
      brokerOrderId: String(json.orderId),
      status: "accepted",
      filledQuantity: 0, // fill confirmation arrives over the WebSocket
      ts: Date.now(),
    };
  }

  async closeBySourceRef(sourceRef: string): Promise<OrderResult> {
    const pos = this.positionsByRef.get(sourceRef);
    if (!pos) {
      return { clientOrderId: sourceRef, status: "rejected", filledQuantity: 0, reason: "no tracked position", ts: Date.now() };
    }
    // Flatten by sending an opposing market order for the same qty.
    const flat = await this.placeOrder({
      clientOrderId: `close-${sourceRef}`,
      accountId: this.accountId,
      side: pos.side === "buy" ? "sell" : "buy",
      symbol: pos.symbol,
      quantity: pos.quantity,
      orderType: "market",
      timeInForce: "ioc",
      originSourceRef: `close-${sourceRef}`,
    });
    this.positionsByRef.delete(sourceRef);
    return flat;
  }
}
