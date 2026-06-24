import type { BrokerAdapter } from "../adapters/brokerAdapter.js";
import { SimulatedBroker } from "../adapters/simulatedBroker.js";
import { TradovateAdapter } from "../adapters/tradovateAdapter.js";
import { Mt5Adapter } from "../adapters/mt5Adapter.js";
import { NinjaTraderAdapter } from "../adapters/ninjatraderAdapter.js";
import { SymbolMap, type SymbolMapEntry } from "../core/symbolMap.js";
import { logger } from "../core/logger.js";

/**
 * One account, as declared in copier.config.json.
 *
 * Secrets are NEVER written in the file. Any string of the form "env:NAME" is
 * replaced at load time with process.env.NAME, so credentials live only in the
 * host's environment/secrets manager (Render → Environment, etc.).
 */
export interface AccountDef {
  id: string;
  adapter: "simulated" | "tradovate" | "mt5" | "ninjatrader";
  /** Canonical⇄native symbol map for this broker. */
  symbols?: SymbolMapEntry[];
  /** Adapter-specific config; see each adapter's config interface. */
  config?: Record<string, unknown>;
}

/** Recursively replace "env:NAME" strings with their environment values. */
export function resolveEnv<T>(value: T): T {
  if (typeof value === "string") {
    if (value.startsWith("env:")) {
      const key = value.slice(4);
      const resolved = process.env[key];
      if (resolved === undefined) {
        throw new Error(`Config references env:${key} but ${key} is not set in the environment`);
      }
      return resolved as unknown as T;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(resolveEnv) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveEnv(v);
    return out as unknown as T;
  }
  return value;
}

/** Build a single live adapter from its declaration. */
export function buildAdapter(def: AccountDef): BrokerAdapter {
  const symbols = new SymbolMap(def.symbols ?? []);
  const cfg = resolveEnv(def.config ?? {});

  switch (def.adapter) {
    case "simulated":
      return new SimulatedBroker({ accountId: def.id, symbols, ...(cfg as object) });

    case "tradovate":
      return new TradovateAdapter({ accountId: def.id, symbols, ...(cfg as object) } as any);

    case "mt5":
      return new Mt5Adapter({ accountId: def.id, symbols, ...(cfg as object) } as any);

    case "ninjatrader":
      return new NinjaTraderAdapter({ accountId: def.id, symbols, ...(cfg as object) } as any);

    default:
      throw new Error(`Unknown adapter type "${(def as AccountDef).adapter}" for account ${def.id}`);
  }
}

/** Build every adapter declared in config, logging what was wired. */
export function buildAdapters(accounts: AccountDef[]): BrokerAdapter[] {
  return accounts.map((a) => {
    const adapter = buildAdapter(a);
    logger.info("factory", `built ${a.adapter} adapter for account ${a.id}`);
    return adapter;
  });
}
