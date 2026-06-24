/**
 * Symbol mapping.
 *
 * The single most common reason a copier silently does the wrong thing is a
 * symbol mismatch: MT5 calls it "EURUSD.r", Tradovate trades the "M6E" micro,
 * NinjaTrader wants "6E 09-25". The engine works purely in canonical symbols;
 * each adapter owns a SymbolMap to translate at the edges.
 */

export interface SymbolMapEntry {
  canonical: string; // internal name, e.g. "EURUSD"
  native: string; // broker-native name, e.g. "EURUSD.r"
}

export class SymbolMap {
  private toCanonical = new Map<string, string>();
  private toNative = new Map<string, string>();

  constructor(entries: SymbolMapEntry[] = []) {
    for (const e of entries) this.add(e.canonical, e.native);
  }

  add(canonical: string, native: string): this {
    this.toCanonical.set(native.toUpperCase(), canonical.toUpperCase());
    this.toNative.set(canonical.toUpperCase(), native);
    return this;
  }

  /** Native -> canonical. Falls back to the input if no mapping exists. */
  canonicalize(native: string): string {
    return this.toCanonical.get(native.toUpperCase()) ?? native.toUpperCase();
  }

  /** Canonical -> native. Falls back to the input if no mapping exists. */
  nativize(canonical: string): string {
    return this.toNative.get(canonical.toUpperCase()) ?? canonical;
  }

  /** Whether this adapter explicitly knows how to trade a canonical symbol. */
  knows(canonical: string): boolean {
    return this.toNative.has(canonical.toUpperCase());
  }
}
