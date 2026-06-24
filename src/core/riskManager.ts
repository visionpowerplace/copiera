import type { CopyRule, Side, TradeEvent, AccountInfo } from "./types.js";

export interface SizingContext {
  rule: CopyRule;
  event: TradeEvent;
  sourceAccount?: AccountInfo;
  destAccount?: AccountInfo;
}

export interface SizingDecision {
  /** Final quantity to send to the destination. May be 0 (=> skip). */
  quantity: number;
  /** Final side after considering `reverse`. */
  side: Side;
  /** Human-readable explanation, surfaced in the activity log. */
  rationale: string;
  /** If true, the trade should NOT be copied. */
  skip: boolean;
}

const flip = (s: Side): Side => (s === "buy" ? "sell" : "buy");

/** Round a quantity to a sane precision and clamp tiny values to 0. */
function normalizeQty(q: number): number {
  if (!Number.isFinite(q) || q <= 0) return 0;
  // FX lots go to 2dp (micro-lot granularity); futures should be whole numbers,
  // which callers enforce via maxQuantityPerTrade / instrument metadata.
  return Math.round(q * 100) / 100;
}

/**
 * Decide how to size and direct a copied trade. Pure function: no I/O, fully
 * deterministic, which is exactly what the test suite leans on.
 */
export function decideSizing(ctx: SizingContext): SizingDecision {
  const { rule, event } = ctx;
  const symbol = event.symbol.toUpperCase();

  // --- Filters -------------------------------------------------------------
  if (!rule.enabled) {
    return { quantity: 0, side: event.side, skip: true, rationale: "rule disabled" };
  }
  if (rule.symbolBlacklist?.map((s) => s.toUpperCase()).includes(symbol)) {
    return { quantity: 0, side: event.side, skip: true, rationale: `symbol ${symbol} blacklisted` };
  }
  if (
    rule.symbolWhitelist &&
    rule.symbolWhitelist.length > 0 &&
    !rule.symbolWhitelist.map((s) => s.toUpperCase()).includes(symbol)
  ) {
    return { quantity: 0, side: event.side, skip: true, rationale: `symbol ${symbol} not in whitelist` };
  }

  // --- Sizing --------------------------------------------------------------
  let qty: number;
  let basis: string;
  switch (rule.sizing.mode) {
    case "fixed": {
      qty = rule.sizing.fixedQuantity ?? 0;
      basis = `fixed ${qty}`;
      break;
    }
    case "multiplier": {
      const m = rule.sizing.multiplier ?? 1;
      qty = event.quantity * m;
      basis = `${event.quantity} x ${m}`;
      break;
    }
    case "equity": {
      const m = rule.sizing.multiplier ?? 1;
      const srcEq = ctx.sourceAccount?.equity;
      const dstEq = ctx.destAccount?.equity;
      if (!srcEq || srcEq <= 0 || !dstEq || dstEq <= 0) {
        // Fail safe: if we can't read equity we do NOT guess — skip the trade.
        return {
          quantity: 0,
          side: event.side,
          skip: true,
          rationale: "equity sizing requested but account equity unavailable",
        };
      }
      const ratio = dstEq / srcEq;
      qty = event.quantity * ratio * m;
      basis = `${event.quantity} x (eq ${dstEq}/${srcEq}=${ratio.toFixed(3)}) x ${m}`;
      break;
    }
    default:
      return { quantity: 0, side: event.side, skip: true, rationale: "unknown sizing mode" };
  }

  qty = normalizeQty(qty);

  // --- Hard caps -----------------------------------------------------------
  let capNote = "";
  if (rule.maxQuantityPerTrade != null && qty > rule.maxQuantityPerTrade) {
    capNote = ` (capped from ${qty} to ${rule.maxQuantityPerTrade})`;
    qty = rule.maxQuantityPerTrade;
  }

  if (qty <= 0) {
    return { quantity: 0, side: event.side, skip: true, rationale: `sized to zero (${basis})` };
  }

  const side = rule.reverse ? flip(event.side) : event.side;
  const dir = rule.reverse ? " reversed" : "";

  return {
    quantity: qty,
    side,
    skip: false,
    rationale: `${basis}${capNote}${dir} -> ${qty} ${side} ${symbol}`,
  };
}
