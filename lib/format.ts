// Token Radar 01 — Shared formatting utilities
// Re-authored 2026-11-30: single source of truth for number presentation.

export const SI_SUFFIXES = ["", "K", "M", "B", "T"] as const;

export function formatCompact(n: number, decimals = 2): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs < 1000) return n.toFixed(decimals);
  const exp = Math.min(Math.floor(Math.log10(abs) / 3), SI_SUFFIXES.length - 1);
  const val = abs / 10 ** (3 * exp);
  return (n < 0 ? "-" : "") + val.toFixed(decimals) + SI_SUFFIXES[exp];
}

export function formatUsd(n: number, compact = true): string {
  if (!Number.isFinite(n)) return "$—";
  const pref = n < 0 ? "-$" : "$";
  const abs = Math.abs(n);
  if (compact) return pref + formatCompact(abs, 2);
  return pref + abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatPct(n: number | null, showSign = true): string {
  if (n === null || !Number.isFinite(n)) return "—";
  const sign = showSign && n > 0 ? "+" : "";
  return sign + n.toFixed(2) + "%";
}

export function formatBps(n: number): string {
  return (n * 100).toFixed(1) + "bp";
}

export function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function safeInt(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n);
  return Number.isSafeInteger(r) ? r : (r > 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER);
}

export const GAS_COST_USD: Readonly<Record<string, number>> = {
  Ethereum: 6.0, Arbitrum: 0.10, Optimism: 0.08, Base: 0.05,
  Polygon: 0.02, Avalanche: 0.08, BNB: 0.15, Solana: 0.002,
  Sui: 0.005, Aptos: 0.005,
} as const;

export function gasForChain(chain: string): number {
  return GAS_COST_USD[chain] ?? 0.05;
}
