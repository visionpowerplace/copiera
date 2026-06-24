import { randomUUID } from "node:crypto";
import type { BrokerAdapter } from "../adapters/brokerAdapter.js";
import { decideSizing } from "./riskManager.js";
import type {
  AccountInfo,
  CopyRule,
  OrderRequest,
  OrderResult,
  Position,
  TradeEvent,
} from "./types.js";
import { logger } from "./logger.js";

interface CopyLinkRecord {
  sourceRef: string;
  destinationAccountId: string;
  clientOrderId: string;
  brokerOrderId?: string;
}

export interface EngineStats {
  eventsReceived: number;
  ordersPlaced: number;
  ordersRejected: number;
  ordersSkipped: number;
  closesPropagated: number;
}

/**
 * The CopierEngine owns the set of adapters and copy rules, listens to every
 * source adapter, and fans out each event to the destination adapters that
 * subscribe to it via a rule.
 */
export class CopierEngine {
  private adapters = new Map<string, BrokerAdapter>(); // accountId -> adapter
  private rules: CopyRule[] = [];

  /** Idempotency guard: eventIds we've already acted on. */
  private processedEvents = new Set<string>();

  /**
   * Correlation: for each source position ref, the destination orders we
   * opened from it, so a later "closed" event flattens the right positions.
   */
  private links = new Map<string, CopyLinkRecord[]>();

  private accountCache = new Map<string, AccountInfo>();

  stats: EngineStats = {
    eventsReceived: 0,
    ordersPlaced: 0,
    ordersRejected: 0,
    ordersSkipped: 0,
    closesPropagated: 0,
  };

  private running = false;
  private reconcileTimer?: ReturnType<typeof setInterval>;
  /** Follower-protection on/off and how often it sweeps (ms). */
  followerProtection = { enabled: true, intervalMs: 5000 };

  registerAdapter(adapter: BrokerAdapter): void {
    this.adapters.set(adapter.accountId, adapter);
    adapter.onTradeEvent((event) => {
      // Only react once the engine is running, and only to source accounts.
      if (this.running) void this.handleEvent(event);
    });
    adapter.onConnectionChange((connected) => {
      logger.info("engine", `adapter ${adapter.name}:${adapter.accountId} ${connected ? "connected" : "disconnected"}`);
    });
    logger.info("engine", `registered adapter ${adapter.name}:${adapter.accountId}`);
  }

  getAdapter(accountId: string): BrokerAdapter | undefined {
    return this.adapters.get(accountId);
  }

  /** Remove an adapter from active routing (e.g. a disconnected account). */
  unregisterAdapter(accountId: string): void {
    this.adapters.delete(accountId);
    this.accountCache.delete(accountId);
    logger.info("engine", `unregistered adapter ${accountId}`);
  }

  listAdapters(): BrokerAdapter[] {
    return [...this.adapters.values()];
  }

  setRules(rules: CopyRule[]): void {
    this.rules = rules;
    logger.info("engine", `loaded ${rules.length} copy rule(s)`);
  }

  getRules(): CopyRule[] {
    return this.rules;
  }

  upsertRule(rule: CopyRule): void {
    const i = this.rules.findIndex((r) => r.id === rule.id);
    if (i >= 0) this.rules[i] = rule;
    else this.rules.push(rule);
    logger.info("engine", `upserted rule ${rule.id}`);
  }

  removeRule(id: string): void {
    this.rules = this.rules.filter((r) => r.id !== id);
  }

  async start(): Promise<void> {
    this.running = true;
    // Connect every adapter and warm the account cache.
    await Promise.all(
      this.listAdapters().map(async (a) => {
        if (!a.isConnected()) await a.connect();
        try {
          this.accountCache.set(a.accountId, await a.getAccountInfo());
        } catch (err) {
          logger.warn("engine", `could not read account info for ${a.accountId}`, String(err));
        }
      }),
    );
    logger.info("engine", "copier started");

    if (this.followerProtection.enabled && !this.reconcileTimer) {
      this.reconcileTimer = setInterval(() => {
        if (this.running) void this.reconcileFollowers();
      }, this.followerProtection.intervalMs);
      this.reconcileTimer.unref?.();
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
    logger.info("engine", "copier stopped (adapters remain connected)");
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Rules whose source is this account and that are enabled. */
  private rulesForSource(sourceAccountId: string): CopyRule[] {
    return this.rules.filter((r) => r.enabled && r.sourceAccountId === sourceAccountId);
  }

  private async handleEvent(event: TradeEvent): Promise<void> {
    this.stats.eventsReceived++;

    if (this.processedEvents.has(event.eventId)) {
      logger.debug("engine", `duplicate event ${event.eventId} ignored`);
      return;
    }
    this.processedEvents.add(event.eventId);

    const rules = this.rulesForSource(event.accountId);
    if (rules.length === 0) return;

    if (event.type === "closed") {
      await this.propagateClose(event, rules);
      return;
    }

    if (event.type === "opened" || event.type === "partial_fill") {
      await this.propagateOpen(event, rules);
      return;
    }

    // "modified" (SL/TP changes) — left as a documented extension point.
    logger.debug("engine", `event type ${event.type} not yet propagated`, event.eventId);
  }

  private async propagateOpen(event: TradeEvent, rules: CopyRule[]): Promise<void> {
    await Promise.all(
      rules.map(async (rule) => {
        const dest = this.adapters.get(rule.destinationAccountId);
        if (!dest) {
          logger.warn("engine", `rule ${rule.id} destination ${rule.destinationAccountId} has no adapter`);
          return;
        }

        const decision = decideSizing({
          rule,
          event,
          sourceAccount: this.accountCache.get(rule.sourceAccountId),
          destAccount: this.accountCache.get(rule.destinationAccountId),
        });

        if (decision.skip) {
          this.stats.ordersSkipped++;
          logger.info("copy", `skip [${rule.id}] ${decision.rationale}`);
          return;
        }

        const order: OrderRequest = {
          clientOrderId: randomUUID(),
          accountId: dest.accountId,
          side: decision.side,
          symbol: event.symbol,
          quantity: decision.quantity,
          orderType: event.orderType,
          price: event.price,
          stopLoss: rule.copyStops ? event.stopLoss : undefined,
          takeProfit: rule.copyStops ? event.takeProfit : undefined,
          timeInForce: "gtc",
          originSourceRef: event.sourceRef,
        };

        try {
          const result = await dest.placeOrder(order);
          this.recordResult(rule, event, order, result);
        } catch (err) {
          this.stats.ordersRejected++;
          logger.error("copy", `place failed [${rule.id}] -> ${dest.accountId}`, String(err));
        }
      }),
    );
  }

  private recordResult(
    rule: CopyRule,
    event: TradeEvent,
    order: OrderRequest,
    result: OrderResult,
  ): void {
    if (result.status === "rejected" || result.status === "cancelled") {
      this.stats.ordersRejected++;
      logger.warn("copy", `rejected [${rule.id}] -> ${order.accountId}: ${result.reason ?? "no reason"}`);
      return;
    }

    this.stats.ordersPlaced++;
    const record: CopyLinkRecord = {
      sourceRef: event.sourceRef,
      destinationAccountId: order.accountId,
      clientOrderId: order.clientOrderId,
      brokerOrderId: result.brokerOrderId,
    };
    const existing = this.links.get(event.sourceRef) ?? [];
    existing.push(record);
    this.links.set(event.sourceRef, existing);

    logger.info(
      "copy",
      `copied [${rule.id}] ${order.side} ${order.quantity} ${order.symbol} -> ${order.accountId} (${result.status}@${result.avgFillPrice ?? "mkt"})`,
    );
  }

  private async propagateClose(event: TradeEvent, rules: CopyRule[]): Promise<void> {
    const records = this.links.get(event.sourceRef);
    if (!records || records.length === 0) {
      logger.debug("engine", `close for ${event.sourceRef} had no copied positions`);
      return;
    }

    const destAccountsInScope = new Set(rules.map((r) => r.destinationAccountId));

    await Promise.all(
      records
        .filter((rec) => destAccountsInScope.has(rec.destinationAccountId))
        .map(async (rec) => {
          const dest = this.adapters.get(rec.destinationAccountId);
          if (!dest) return;
          try {
            const result = await dest.closeBySourceRef(event.sourceRef);
            if (result.status === "rejected") {
              logger.warn("copy", `close rejected -> ${rec.destinationAccountId}: ${result.reason}`);
            } else {
              this.stats.closesPropagated++;
              logger.info("copy", `closed mirror of ${event.sourceRef} -> ${rec.destinationAccountId}`);
            }
          } catch (err) {
            logger.error("copy", `close failed -> ${rec.destinationAccountId}`, String(err));
          }
        }),
    );

    this.links.delete(event.sourceRef);
  }

  /**
   * Panic button: close every follower position we currently track, across all
   * destinations. Returns the number of close attempts issued. Mirrors
   * Tradesyncer's "Flatten Group".
   */
  async flattenAllFollowers(): Promise<number> {
    let count = 0;
    for (const [sourceRef, records] of this.links) {
      for (const rec of records) {
        const dest = this.adapters.get(rec.destinationAccountId);
        if (!dest) continue;
        try {
          await dest.closeBySourceRef(sourceRef);
          count++;
        } catch (err) {
          logger.error("copy", `flatten failed -> ${rec.destinationAccountId}`, String(err));
        }
      }
    }
    this.links.clear();
    logger.warn("engine", `flatten-all issued ${count} close(s)`);
    return count;
  }

  /**
   * Follower protection: close any follower position whose originating source
   * position is no longer tracked as open (e.g. the leader went flat but a
   * close didn't propagate due to a reject/latency). Keeps followers aligned
   * to the leader. Runs on a timer while the copier is active.
   */
  async reconcileFollowers(): Promise<number> {
    const followerIds = new Set(this.rules.filter((r) => r.enabled).map((r) => r.destinationAccountId));
    const openRefs = new Set(this.links.keys());
    let closed = 0;
    for (const id of followerIds) {
      const adapter = this.adapters.get(id);
      if (!adapter) continue;
      let positions;
      try {
        positions = await adapter.getPositions();
      } catch {
        continue;
      }
      for (const pos of positions) {
        if (pos.sourceRef && !openRefs.has(pos.sourceRef)) {
          try {
            await adapter.closeBySourceRef(pos.sourceRef);
            closed++;
            logger.warn("copy", `follower-protection closed orphan ${pos.sourceRef} on ${id}`);
          } catch (err) {
            logger.error("copy", `follower-protection close failed on ${id}`, String(err));
          }
        }
      }
    }
    return closed;
  }

  /** Snapshot for the dashboard. */
  async snapshot() {
    const accounts: AccountInfo[] = [];
    const positions: Position[] = [];
    for (const a of this.listAdapters()) {
      try {
        const info = await a.getAccountInfo();
        this.accountCache.set(a.accountId, info);
        accounts.push(info);
      } catch {
        accounts.push({
          accountId: a.accountId,
          broker: a.name,
          currency: "n/a",
          balance: 0,
          equity: 0,
          connected: a.isConnected(),
        });
      }
      try {
        positions.push(...(await a.getPositions()));
      } catch {
        /* positions are best-effort for the dashboard */
      }
    }
    return {
      running: this.running,
      stats: this.stats,
      accounts,
      positions,
      rules: this.rules,
      openLinks: this.links.size,
    };
  }
}
