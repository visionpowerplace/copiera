import { test } from "node:test";
import assert from "node:assert/strict";
import { decideSizing } from "../src/core/riskManager.ts";
import type { CopyRule, TradeEvent, AccountInfo } from "../src/core/types.ts";

function evt(partial: Partial<TradeEvent> = {}): TradeEvent {
  return {
    eventId: "e1",
    ts: Date.now(),
    accountId: "SRC",
    type: "opened",
    side: "buy",
    symbol: "EURUSD",
    quantity: 1,
    orderType: "market",
    sourceRef: "p1",
    ...partial,
  };
}

function rule(partial: Partial<CopyRule> = {}): CopyRule {
  return {
    id: "r1",
    enabled: true,
    sourceAccountId: "SRC",
    destinationAccountId: "DST",
    sizing: { mode: "multiplier", multiplier: 1 },
    ...partial,
  };
}

test("multiplier sizing scales quantity", () => {
  const d = decideSizing({ rule: rule({ sizing: { mode: "multiplier", multiplier: 3 } }), event: evt({ quantity: 2 }) });
  assert.equal(d.skip, false);
  assert.equal(d.quantity, 6);
  assert.equal(d.side, "buy");
});

test("fixed sizing ignores source quantity", () => {
  const d = decideSizing({ rule: rule({ sizing: { mode: "fixed", fixedQuantity: 5 } }), event: evt({ quantity: 99 }) });
  assert.equal(d.quantity, 5);
});

test("equity sizing scales by equity ratio", () => {
  const src: AccountInfo = { accountId: "SRC", broker: "sim", currency: "USD", balance: 10000, equity: 10000, connected: true };
  const dst: AccountInfo = { accountId: "DST", broker: "sim", currency: "USD", balance: 50000, equity: 50000, connected: true };
  const d = decideSizing({ rule: rule({ sizing: { mode: "equity", multiplier: 1 } }), event: evt({ quantity: 1 }), sourceAccount: src, destAccount: dst });
  assert.equal(d.quantity, 5); // 1 * (50000/10000)
});

test("equity sizing fails safe when equity unavailable", () => {
  const d = decideSizing({ rule: rule({ sizing: { mode: "equity", multiplier: 1 } }), event: evt() });
  assert.equal(d.skip, true);
});

test("maxQuantityPerTrade caps the result", () => {
  const d = decideSizing({ rule: rule({ sizing: { mode: "multiplier", multiplier: 10 }, maxQuantityPerTrade: 4 }), event: evt({ quantity: 1 }) });
  assert.equal(d.quantity, 4);
});

test("reverse flips the side", () => {
  const d = decideSizing({ rule: rule({ reverse: true }), event: evt({ side: "buy" }) });
  assert.equal(d.side, "sell");
});

test("blacklist skips the symbol", () => {
  const d = decideSizing({ rule: rule({ symbolBlacklist: ["EURUSD"] }), event: evt({ symbol: "EURUSD" }) });
  assert.equal(d.skip, true);
});

test("whitelist skips non-listed symbols", () => {
  const d = decideSizing({ rule: rule({ symbolWhitelist: ["GBPUSD"] }), event: evt({ symbol: "EURUSD" }) });
  assert.equal(d.skip, true);
});

test("whitelist allows listed symbols", () => {
  const d = decideSizing({ rule: rule({ symbolWhitelist: ["EURUSD"] }), event: evt({ symbol: "EURUSD" }) });
  assert.equal(d.skip, false);
});

test("disabled rule skips", () => {
  const d = decideSizing({ rule: rule({ enabled: false }), event: evt() });
  assert.equal(d.skip, true);
});
