// Token Radar 01 — Token launch hazard and survival model.
// Turns the cohort table in model.ts into a full survival curve so the
// dashboard can answer "how long until this protocol probably launches?"
// and the report can price a basket against a real time horizon.

import type { BoardRow, RadarRow, SnapshotProtocol } from "./model.ts";
import { HAZARD_UNKNOWN, tokenOdds } from "./model.ts";

export interface SurvivalPoint {
  days: number;
  survival: number;
  hazard: number;
  cdf: number;
}

export interface HazardProfile {
  protocol: string;
  ageDays: number | null;
  cohort: string;
  annualHazard: number;
  medianLaunchDays: number;
  p90LaunchDays: number;
  survivalCurve: SurvivalPoint[];
}

interface Aged {
  name: string;
  age_days?: number | null;
}

function ageOf(row: BoardRow | RadarRow | SnapshotProtocol | Aged): number | null {
  const a = (row as Aged).age_days;
  return typeof a === "number" && Number.isFinite(a) ? a : null;
}

/** Hazard decays as a protocol survives: watchlists that never launched get safer. */
export function hazardDecay(elapsedDays: number): number {
  if (elapsedDays < 180) return 1.25;
  if (elapsedDays < 365) return 1.00;
  if (elapsedDays < 730) return 0.72;
  if (elapsedDays < 1460) return 0.45;
  return 0.32;
}

/**
 * Survival curve under a piecewise-constant hazard, 30-day grid.
 * Survival is conditioned on the protocol having survived to its current age,
 * so an old protocol with no token is not treated as "due" for a launch.
 */
export function survivalCurve(
  annualHazard: number,
  ageDays: number | null,
  horizonDays = 1460
): SurvivalPoint[] {
  const h = annualHazard > 0 ? annualHazard : HAZARD_UNKNOWN;
  const age = ageDays ?? 365;
  let survival = Math.exp(-h * (age / 365));
  const out: SurvivalPoint[] = [];
  for (let d = 0; d <= horizonDays; d += 30) {
    out.push({ days: d, survival: round6(survival), hazard: round6(h * hazardDecay(age + d)), cdf: round6(1 - survival) });
    const step = (h * hazardDecay(age + d)) / 365 * 30;
    survival *= Math.exp(-step);
    if (survival < 0.005) break;
  }
  return out;
}

export function hazardProfile(row: BoardRow | RadarRow | SnapshotProtocol): HazardProfile {
  const age = ageOf(row);
  const { cohort, hazard } = tokenOdds(age);
  const curve = survivalCurve(hazard, age);
  return {
    protocol: (row as { name: string }).name,
    ageDays: age,
    cohort,
    annualHazard: hazard,
    medianLaunchDays: daysUntil(curve, 0.5),
    p90LaunchDays: daysUntil(curve, 0.9),
    survivalCurve: curve,
  };
}

/** First day at which the CDF reaches `p`; -1 when the horizon is too short. */
export function daysUntil(curve: SurvivalPoint[], p: number): number {
  for (const pt of curve) if (pt.cdf >= p) return pt.days;
  return -1;
}

/** Probability of at least one launch event inside `horizonDays`. */
export function launchProbability(annualHazard: number, horizonDays: number): number {
  const perDay = annualHazard / 365;
  return 1 - Math.exp(-perDay * horizonDays);
}

/** Expected value of a farm basket over a horizon, in USD. */
export function portfolioExpectedValue(
  rows: RadarRow[],
  dropShare = 0.07,
  horizonDays = 180
): number {
  let total = 0;
  for (const r of rows) {
    const p = launchProbability(r.annual_hazard || HAZARD_UNKNOWN, horizonDays);
    total += p * r.implied_value_usd * dropShare;
  }
  return Math.round(total);
}

/** EV per dollar of gas — the number that decides whether a farm is worth doing. */
export function evPerGas(
  row: RadarRow,
  dropShare = 0.07,
  horizonDays = 180
): number {
  const gas = row.total_farm_gas_usd > 0 ? row.total_farm_gas_usd : 0.01;
  const p = launchProbability(row.annual_hazard || HAZARD_UNKNOWN, horizonDays);
  return (p * row.implied_value_usd * dropShare) / gas;
}

/** Per-cohort observed vs expected counts, used by the validation panel. */
export function cohortTable(rows: RadarRow[]): Array<{ cohort: string; n: number; meanHazard: number }> {
  const acc = new Map<string, { n: number; sum: number }>();
  for (const r of rows) {
    const key = r.token_odds_cohort || "unknown";
    const slot = acc.get(key) ?? { n: 0, sum: 0 };
    slot.n += 1;
    slot.sum += r.annual_hazard || HAZARD_UNKNOWN;
    acc.set(key, slot);
  }
  return [...acc.entries()]
    .map(([cohort, v]) => ({ cohort, n: v.n, meanHazard: round6(v.sum / v.n) }))
    .sort((a, b) => b.n - a.n);
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}
