import { readFileSync, existsSync } from "node:fs";
import { CopierEngine } from "../core/copierEngine.js";
import { SimulatedBroker } from "../adapters/simulatedBroker.js";
import { SymbolMap } from "../core/symbolMap.js";
import type { CopyRule } from "../core/types.js";
import { logger } from "../core/logger.js";

export interface AppConfig {
  port: number;
  demo: boolean;
  rules: CopyRule[];
}

export function loadConfig(): AppConfig {
  const path = process.env.COPIER_CONFIG ?? "config/copier.config.json";
  const port = Number(process.env.PORT ?? 8080);
  if (existsSync(path)) {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    logger.info("config", `loaded ${path}`);
    return { port, demo: parsed.demo ?? false, rules: parsed.rules ?? [] };
  }
  logger.info("config", "no config file found — starting in DEMO mode");
  return { port, demo: true, rules: [] };
}

/**
 * Demo mode wires three simulated accounts and two copy rules so the dashboard
 * is alive the instant you open it — no broker credentials required. A
 * background "trader" fires sample fills on the master account.
 */
export function bootstrapDemo(engine: CopierEngine): void {
  const fx = new SymbolMap([{ canonical: "EURUSD", native: "EURUSD" }]);

  const master = new SimulatedBroker({ accountId: "MASTER", startingBalance: 50_000, symbols: fx });
  const followerA = new SimulatedBroker({ accountId: "FOLLOWER-A", startingBalance: 100_000, latencyMs: 40, symbols: fx });
  const followerB = new SimulatedBroker({ accountId: "FOLLOWER-B", startingBalance: 25_000, latencyMs: 40, rejectRate: 0.05, symbols: fx });

  engine.registerAdapter(master);
  engine.registerAdapter(followerA);
  engine.registerAdapter(followerB);

  const rules: CopyRule[] = [
    {
      id: "master->A-2x",
      enabled: true,
      sourceAccountId: "MASTER",
      destinationAccountId: "FOLLOWER-A",
      sizing: { mode: "multiplier", multiplier: 2 },
      copyStops: true,
    },
    {
      id: "master->B-equity",
      enabled: true,
      sourceAccountId: "MASTER",
      destinationAccountId: "FOLLOWER-B",
      sizing: { mode: "equity", multiplier: 1 },
      maxQuantityPerTrade: 5,
    },
  ];
  engine.setRules(rules);

  // Background trader: open and later close positions on MASTER.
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

  logger.info("config", "demo mode ready: MASTER -> FOLLOWER-A (2x), FOLLOWER-B (equity)");
}
