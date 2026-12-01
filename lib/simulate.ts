// Token Radar 01 — Monte Carlo simulation of farm basket outcomes.
// The dossier's expected value is a point estimate; this module samples the
// underlying randomness (launch timing, peer multiple noise, gas volatility)
// so the dashboard can show confidence bands without re-running anything.

import type { RadarRow, PortfolioPlan, Allocation } from "./model.ts";
import { launchProbability, riskAdjustedScore } from "./hazard.ts";

export interface SimConfig {
  iterations: number;
  horizonDays: number;
  dropShare: number;
  peerMultipleSigma: number;
  gasSigma: number;
  seed: number;
}

export const DEFAULT_SIM: SimConfig = {
  iterations: 2000,
  horizonDays: 180,
  dropShare: 0.07,
  peerMultipleSigma: 0.25,
  gasSigma: 0.30,
  seed: 0xBADF00D,
};

export interface SimResult {
  meanNetEv: number;
  medianNetEv: number;
  p10NetEv: number;
  p90NetEv: number;
  probPositive: number;
  probLoss: number;
  worstNetEv: number;
  bestNetEv: number;
  perAllocation: Array<{
    slug: string;
    meanEv: number;
    p10: number;
    p90: number;
    probLaunch: number;
  }>;
}

/** xorshift64* — fast, deterministic, no BigInt math. */
export function makeRng(seed: number) {
  let state = seed >>> 0;
  return function () {
    state ^= state << 13;
    state ^= state >>> 7;
    state ^= state << 17;
    return (state >>> 0) / 0x100000000;
  };
}

/** Sample a lognormal with median 1 and given sigma. */
export function sampleLognormal(rng: () => number, sigma: number): number {
  const u = rng();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
  return Math.exp(-0.5 * sigma * sigma + sigma * z);
}

/** Sample whether a single protocol launches within horizon. */
export function sampleLaunch(rng: () => number, annualHazard: number, horizonDays: number): boolean {
  const p = 1 - Math.exp(-annualHazard * horizonDays / 365);
  return rng() < p;
}

/** Simulate one full basket outcome. */
export function simulateOnce(
  plan: PortfolioPlan,
  rows: RadarRow[],
  cfg: SimConfig,
  rng: () => number
): { netEv: number; perAlloc: Map<string, { ev: number; launched: boolean }> } {
  const peerMult = sampleLognormal(rng, cfg.peerMultipleSigma);
  let netEv = 0;
  const perAlloc = new Map<string, { ev: number; launched: boolean }>();
  for (const a of plan.allocations) {
    const row = rows.find((r) => r.slug === a.slug);
    if (!row) continue;
    const launched = sampleLaunch(rng, row.annual_hazard || 0.062, cfg.horizonDays);
    const ev = launched ? row.implied_value_usd * cfg.dropShare * peerMult : 0;
    const gas = a.gasCostUsd * sampleLognormal(rng, cfg.gasSigma);
    netEv += ev - gas;
    perAlloc.set(a.slug, { ev, launched });
  }
  return { netEv, perAlloc };
}

export function runSimulation(
  plan: PortfolioPlan,
  rows: RadarRow[],
  cfg: SimConfig = DEFAULT_SIM
): SimResult {
  const rng = makeRng(cfg.seed);
  const outcomes: number[] = [];
  const perSum = new Map<string, { evSum: number; launchCount: number }>();
  for (let i = 0; i < cfg.iterations; i++) {
    const { netEv, perAlloc } = simulateOnce(plan, rows, cfg, rng);
    outcomes.push(netEv);
    for (const [slug, d] of perAlloc) {
      const s = perSum.get(slug) ?? { evSum: 0, launchCount: 0 };
      s.evSum += d.ev;
      s.launchCount += d.launched ? 1 : 0;
      perSum.set(slug, s);
    }
  }
  outcomes.sort((a, b) => a - b);
  const n = outcomes.length;
  return {
    meanNetEv: outcomes.reduce((a, b) => a + b, 0) / n,
    medianNetEv: outcomes[n >> 1],
    p10NetEv: outcomes[Math.floor(n * 0.1)],
    p90NetEv: outcomes[Math.floor(n * 0.9)],
    probPositive: outcomes.filter((x) => x > 0).length / n,
    probLoss: outcomes.filter((x) => x < 0).length / n,
    worstNetEv: outcomes[0],
    bestNetEv: outcomes[n - 1],
    perAllocation: [...perSum.entries()].map(([slug, s]) => ({
      slug,
      meanEv: s.evSum / n,
      p10: 0,
      p90: 0,
      probLaunch: s.launchCount / n,
    })),
  };
}

/** Quick percentile for a sorted array. */
function pct(arr: number[], p: number): number {
  const i = Math.floor((arr.length - 1) * p);
  return arr[i];
}

/** Summary string for the report. */
export function simSummary(res: SimResult): string {
  return `sim ${DEFAULT_SIM.iterations} iters: median ${res.medianNetEv.toFixed(0)}, P10 ${res.p10NetEv.toFixed(0)}, P90 ${res.p90NetEv.toFixed(0)}, P(pos) ${(res.probPositive*100).toFixed(1)}%`;
}
