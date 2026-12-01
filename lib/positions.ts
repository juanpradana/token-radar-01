// Token Radar 01 — Capital allocation across a farm basket.
// Given a budget, decide how much to put into each candidate while keeping
// gas spend inside a share of capital and no single position above a cap.

import type { RadarRow } from "./model.ts";
import { evPerGas, launchProbability } from "./hazard.ts";

export interface SizingConfig {
  minPositionUsd: number;
  maxPositionPct: number;
  maxGasShare: number;
  horizonDays: number;
  dropShare: number;
}

export const DEFAULT_SIZING: SizingConfig = {
  minPositionUsd: 50,
  maxPositionPct: 0.25,
  maxGasShare: 0.30,
  horizonDays: 180,
  dropShare: 0.07,
};

export interface Allocation {
  rank: number;
  slug: string;
  name: string;
  allocationUsd: number;
  pctOfBudget: number;
  gasCostUsd: number;
  expectedValueUsd: number;
  netEvUsd: number;
}

export interface PortfolioPlan {
  budgetUsd: number;
  allocations: Allocation[];
  allocatedUsd: number;
  gasUsd: number;
  gasShare: number;
  netEvUsd: number;
  unallocatedUsd: number;
  dropped: number;
}

/**
 * Rank by EV per gas dollar, then fill greedily while the gas budget lasts.
 * Positions shrink to the per-name cap; anything under the minimum is dropped
 * rather than padded, because a $12 farm position is all cost and no upside.
 */
export function allocate(
  rows: RadarRow[],
  budgetUsd: number,
  cfg: SizingConfig = DEFAULT_SIZING
): PortfolioPlan {
  const eligible = rows.filter((r) => r.verdict !== "SKIP" && r.implied_value_usd > 0);
  const ranked = eligible
    .map((r) => ({ r, eff: evPerGas(r, cfg.dropShare, cfg.horizonDays) }))
    .sort((a, b) => b.eff - a.eff);

  const cap = budgetUsd * cfg.maxPositionPct;
  const gasCeiling = budgetUsd * cfg.maxGasShare;
  const allocations: Allocation[] = [];
  let gasUsed = 0;
  let spent = 0;
  let dropped = 0;

  for (const { r } of ranked) {
    const gas = Math.max(0, r.total_farm_gas_usd);
    if (gasUsed + gas > gasCeiling) { dropped += 1; continue; }
    const room = Math.min(cap, budgetUsd - spent);
    if (room < cfg.minPositionUsd) { dropped += 1; continue; }
    const p = launchProbability(r.annual_hazard, cfg.horizonDays);
    const ev = p * r.implied_value_usd * cfg.dropShare;
    allocations.push({
      rank: allocations.length + 1,
      slug: r.slug,
      name: r.name,
      allocationUsd: Math.round(room),
      pctOfBudget: round2((room / budgetUsd) * 100),
      gasCostUsd: round2(gas),
      expectedValueUsd: Math.round(ev),
      netEvUsd: Math.round(ev - gas),
    });
    gasUsed += gas;
    spent += room;
  }

  return {
    budgetUsd,
    allocations,
    allocatedUsd: Math.round(spent),
    gasUsd: round2(gasUsed),
    gasShare: round4(budgetUsd > 0 ? gasUsed / budgetUsd : 0),
    netEvUsd: allocations.reduce((s, a) => s + a.netEvUsd, 0),
    unallocatedUsd: Math.round(budgetUsd - spent),
    dropped,
  };
}

/** Equal weight across the FARM verdicts; used as the naive benchmark. */
export function equalWeight(
  rows: RadarRow[],
  budgetUsd: number,
  cfg: SizingConfig = DEFAULT_SIZING
): PortfolioPlan {
  const farms = rows.filter((r) => r.verdict === "FARM");
  if (farms.length === 0) return allocate(rows, budgetUsd, cfg);
  const cap = budgetUsd * cfg.maxPositionPct;
  const per = Math.min(budgetUsd / farms.length, cap);
  const allocations: Allocation[] = farms.map((r, i) => {
    const p = launchProbability(r.annual_hazard, cfg.horizonDays);
    const ev = p * r.implied_value_usd * cfg.dropShare;
    return {
      rank: i + 1,
      slug: r.slug,
      name: r.name,
      allocationUsd: Math.round(per),
      pctOfBudget: round2((per / budgetUsd) * 100),
      gasCostUsd: round2(r.total_farm_gas_usd),
      expectedValueUsd: Math.round(ev),
      netEvUsd: Math.round(ev - r.total_farm_gas_usd),
    };
  });
  const spent = allocations.reduce((s, a) => s + a.allocationUsd, 0);
  const gas = allocations.reduce((s, a) => s + a.gasCostUsd, 0);
  return {
    budgetUsd,
    allocations,
    allocatedUsd: spent,
    gasUsd: round2(gas),
    gasShare: round4(budgetUsd > 0 ? gas / budgetUsd : 0),
    netEvUsd: allocations.reduce((s, a) => s + a.netEvUsd, 0),
    unallocatedUsd: Math.round(budgetUsd - spent),
    dropped: 0,
  };
}

/** Scale every allocation by k without re-running the ranking. */
export function scalePlan(plan: PortfolioPlan, k: number): PortfolioPlan {
  const allocations = plan.allocations.map((a) => ({
    ...a,
    allocationUsd: Math.round(a.allocationUsd * k),
    expectedValueUsd: Math.round(a.expectedValueUsd * k),
    netEvUsd: Math.round(a.netEvUsd * k),
  }));
  const spent = allocations.reduce((s, a) => s + a.allocationUsd, 0);
  return {
    ...plan,
    budgetUsd: Math.round(plan.budgetUsd * k),
    allocations,
    allocatedUsd: spent,
    netEvUsd: allocations.reduce((s, a) => s + a.netEvUsd, 0),
    unallocatedUsd: Math.round(plan.budgetUsd * k - spent),
  };
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}
