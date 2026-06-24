import { readFileSync, existsSync } from "node:fs";
import type { CopierEngine } from "../core/copierEngine.js";
import { SimulatedBroker } from "../adapters/simulatedBroker.js";
import { ConnectionManager } from "./connectionManager.js";
import type { AccountDef, ChildSettings } from "./connectionManager.js";
import { logger } from "../core/logger.js";

/** A config account = adapter definition + optional follower settings + label. */
export type AccountConfig = AccountDef & Partial<ChildSettings> & { label?: string };

export interface AppConfig {
  port: number;
  demo: boolean;
  leader?: string;
  accounts: AccountConfig[];
}

export function loadConfig(): AppConfig {
  const path = process.env.COPIER_CONFIG ?? "config/copier.config.json";
  const port = Number(process.env.PORT ?? 8080);
  if (existsSync(path)) {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const demo = parsed.demo ?? false;
    logger.info(
      "config",
      `loaded ${path} (${demo ? "demo" : "LIVE"} mode, ${(parsed.accounts ?? []).length} account(s), leader=${parsed.leader ?? "—"})`,
    );
    return { port, demo, leader: parsed.leader, accounts: parsed.accounts ?? [] };
  }
  logger.info("config", "no config file found — starting in DEMO mode");
  return { port, demo: true, accounts: [] };
}

/**
 * Demo mode wires three simulated accounts via the ConnectionManager (MASTER is
 * the leader), so the new Connections UI is populated and a background "trader"
 * fires sample fills on the leader.
 */
export function bootstrapDemo(cm: ConnectionManager, engine: CopierEngine): void {
  const fx = [{ canonical: "EURUSD", native: "EURUSD" }];

  cm.add(ConnectionManager.fromConfig({
    id: "MASTER", adapter: "simulated", label: "Master (sim)", symbols: fx,
    config: { startingBalance: 50_000 },
  }));
  cm.add(ConnectionManager.fromConfig({
    id: "FOLLOWER-A", adapter: "simulated", label: "Follower A (sim)", symbols: fx,
    config: { startingBalance: 100_000, latencyMs: 40 },
    enabled: true, sizing: { mode: "multiplier", multiplier: 2 }, copyStops: true,
  }));
  cm.add(ConnectionManager.fromConfig({
    id: "FOLLOWER-B", adapter: "simulated", label: "Follower B (sim)", symbols: fx,
    config: { startingBalance: 25_000, latencyMs: 40, rejectRate: 0.05 },
    enabled: true, sizing: { mode: "equity", multiplier: 1 }, maxQuantityPerTrade: 5,
  }));
  cm.setLeader("MASTER");

  // Background trader: open and later close positions on the leader.
  const master = engine.getAdapter("MASTER") as SimulatedBroker;
  const openRefs: { ref: string; side: "buy" | "sell"; qty: number }[] = [];
  setInterval(() => {
    if (!engine.isRunning()) return;
    if (openRefs.length < 4 && Math.random() > 0.4) {
      const side = Math.random() > 0.5 ? "buy" : "sell";
      const qty = Math.round((Math.random() * 1.5 + 0.5) * 100) / 100;
      const ref = master.emitFill({ side, symbol: "EURUSD", quantity: qty, price: 1.08 + Math.random() * 0.01 });
      openRefs.push({ ref, side, qty });
    } else if (openRefs.length > 0) {
      const t = openRefs.shift()!;
      master.emitClose(t.ref, "EURUSD", t.side, t.qty);
    }
  }, 4000);

  logger.info("config", "demo ready: MASTER (leader) -> FOLLOWER-A (2x), FOLLOWER-B (equity)");
}
