// Token Radar 01 — Gas cost model per chain and farm-plan costing.
// Pure TypeScript, zero deps. Used by scoring, positions, and report.

import type { SnapshotProtocol, FarmStep, BoardRow, RadarRow } from "./model.ts";

export interface GasConfig {
  base_usd: Record<string, number>;      // single transaction cost estimate
  l1_penalty: number;                    // extra for L1 settlement if needed
  bridge_usd: number;                    // one-time bridge cost
  swap_usd: number;                      // DEX swap cost
}

export const DEFAULT_GAS: GasConfig = {
  base_usd: {
    ethereum: 4.20,
    arbitrum: 0.08,
    optimism: 0.07,
    base: 0.06,
    polygon: 0.02,
    avalanche: 0.03,
    fantom: 0.02,
    zksync: 0.05,
    linea: 0.05,
    scroll: 0.05,
    mantle: 0.04,
    "solana": 0.001,
    "sui": 0.001,
    "aptos": 0.001,
    "celo": 0.01,
    "gnosis": 0.01,
  },
  l1_penalty: 8.00,
  bridge_usd: 2.50,
  swap_usd: 0.80,
};

export function unitGas(chain: string, cfg: GasConfig = DEFAULT_GAS): number {
  const c = chain.toLowerCase();
  if (c in cfg.base_usd) return cfg.base_usd[c];
  return 0.10;
}

export function farmPlanGas(
  steps: FarmStep[],
  chain: string,
  cfg: GasConfig = DEFAULT_GAS
): number {
  let gas = 0;
  for (const s of steps) {
    const txt = s.text.toLowerCase();
    if (txt.includes("bridge")) gas += cfg.bridge_usd;
    else if (txt.includes("swap") || txt.includes("dex")) gas += cfg.swap_usd;
    else gas += unitGas(chain, cfg);
  }
  return Math.round(gas * 100) / 100;
}

export function chainFromSlug(slug: string): string {
  const prefixes = ["eth-", "arb-", "op-", "base-", "poly-", "avax-", "ftm-", "zk-", "linea-", "scroll-", "mnt-"];
  for (const p of prefixes) if (slug.startsWith(p)) return p.slice(0, -1);
  return "ethereum";
}

export function breakevenTvl(
  impliedValue: number,
  dropShare: number,
  gasCost: number
): number {
  if (dropShare <= 0) return Infinity;
  return Math.max(1, Math.ceil(gasCost / (impliedValue * dropShare)));
}

export function totalFarmCost(
  rows: RadarRow[],
  budgetUsd: number,
  cfg: GasConfig = DEFAULT_GAS
): number {
  return rows.reduce((sum, r) => sum + r.total_farm_gas_usd, 0);
}

export function gasBudgetShare(gasTotal: number, budget: number): number {
  return budget > 0 ? gasTotal / budget : 0;
}
