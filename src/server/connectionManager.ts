import type { CopierEngine } from "../core/copierEngine.js";
import type { BrokerAdapter } from "../adapters/brokerAdapter.js";
import { SimulatedBroker } from "../adapters/simulatedBroker.js";
import { buildAdapter, type AccountDef } from "./adapterFactory.js";
export type { AccountDef } from "./adapterFactory.js";
import type { CopyRule, Side } from "../core/types.js";
import { logger } from "../core/logger.js";

/** Per-account copy settings (the "follower" configuration). */
export interface ChildSettings {
  enabled: boolean;
  sizing: CopyRule["sizing"];
  reverse?: boolean;
  maxQuantityPerTrade?: number;
  copyStops?: boolean;
}

export interface ManagedAccount {
  def: AccountDef;
  label: string;
  settings: ChildSettings;
}

export interface AccountView {
  id: string;
  label: string;
  adapter: string;
  role: "leader" | "follower";
  enabled: boolean;
  connected: boolean;
  sizing: CopyRule["sizing"];
  reverse: boolean;
  maxQuantityPerTrade?: number;
  copyStops: boolean;
}

const defaultSettings = (): ChildSettings => ({
  enabled: true,
  sizing: { mode: "multiplier", multiplier: 1 },
  copyStops: true,
});

/**
 * Sits on top of the engine and presents an account-centric model:
 *   add accounts (connections) → pick ONE leader → the rest are followers.
 * It derives the engine's CopyRules (leader → each enabled follower) and keeps
 * them in sync whenever the leader or a follower's settings change.
 */
export class ConnectionManager {
  private engine: CopierEngine;
  private accounts = new Map<string, ManagedAccount>();
  leaderId?: string;

  constructor(engine: CopierEngine) {
    this.engine = engine;
  }

  /** Add a connection/account. The first one added becomes the leader. */
  add(account: ManagedAccount): BrokerAdapter {
    const adapter = buildAdapter(account.def);
    this.accounts.set(account.def.id, account);
    this.engine.registerAdapter(adapter);
    if (this.engine.isRunning() && !adapter.isConnected()) {
      void adapter.connect().catch((e) => logger.error("connections", `connect ${account.def.id} failed`, String(e)));
    }
    if (!this.leaderId) this.leaderId = account.def.id;
    this.sync();
    return adapter;
  }

  remove(id: string): void {
    this.accounts.delete(id);
    this.engine.unregisterAdapter(id);
    if (this.leaderId === id) this.leaderId = this.accounts.keys().next().value as string | undefined;
    this.sync();
  }

  setLeader(id: string): void {
    if (!this.accounts.has(id)) throw new Error(`unknown account ${id}`);
    this.leaderId = id;
    logger.info("connections", `leader set to ${id}`);
    this.sync();
  }

  updateChild(id: string, patch: Partial<ChildSettings>): void {
    const acct = this.accounts.get(id);
    if (!acct) throw new Error(`unknown account ${id}`);
    acct.settings = { ...acct.settings, ...patch };
    this.sync();
  }

  /** Derive and install the engine's copy rules from the leader/follower model. */
  private sync(): void {
    if (!this.leaderId) {
      this.engine.setRules([]);
      return;
    }
    const rules: CopyRule[] = [];
    for (const [id, acct] of this.accounts) {
      if (id === this.leaderId || !acct.settings.enabled) continue;
      rules.push({
        id: `${this.leaderId}->${id}`,
        enabled: true,
        sourceAccountId: this.leaderId,
        destinationAccountId: id,
        sizing: acct.settings.sizing,
        reverse: acct.settings.reverse,
        maxQuantityPerTrade: acct.settings.maxQuantityPerTrade,
        copyStops: acct.settings.copyStops,
      });
    }
    this.engine.setRules(rules);
  }

  list(): AccountView[] {
    return [...this.accounts.values()].map((a) => {
      const adapter = this.engine.getAdapter(a.def.id);
      return {
        id: a.def.id,
        label: a.label,
        adapter: a.def.adapter,
        role: a.def.id === this.leaderId ? "leader" : "follower",
        enabled: a.settings.enabled,
        connected: adapter?.isConnected() ?? false,
        sizing: a.settings.sizing,
        reverse: a.settings.reverse ?? false,
        maxQuantityPerTrade: a.settings.maxQuantityPerTrade,
        copyStops: a.settings.copyStops ?? false,
      };
    });
  }

  /** Fire a test trade on the leader — only works if the leader is simulated. */
  testFill(): { ok: boolean; reason?: string } {
    if (!this.leaderId) return { ok: false, reason: "no leader selected" };
    const adapter = this.engine.getAdapter(this.leaderId);
    if (!(adapter instanceof SimulatedBroker)) {
      return { ok: false, reason: "test fills only work when the leader is a simulated account" };
    }
    const side: Side = Math.random() > 0.5 ? "buy" : "sell";
    adapter.emitFill({ side, symbol: "EURUSD", quantity: Math.round((Math.random() + 0.5) * 100) / 100, price: 1.08 + Math.random() * 0.01 });
    return { ok: true };
  }

  static fromConfig(def: AccountDef & Partial<ChildSettings> & { label?: string }): ManagedAccount {
    const { label, enabled, sizing, reverse, maxQuantityPerTrade, copyStops, ...rest } = def;
    const base = defaultSettings();
    return {
      def: rest as AccountDef,
      label: label ?? def.id,
      settings: {
        enabled: enabled ?? base.enabled,
        sizing: sizing ?? base.sizing,
        reverse,
        maxQuantityPerTrade,
        copyStops: copyStops ?? base.copyStops,
      },
    };
  }
}
