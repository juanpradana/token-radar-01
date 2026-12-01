// Token Radar 01 — Alternative ranking profiles.
// The board ships one ranking (implied value). Different investors care about
// different things, so this module gives five extra orderings plus a composite,
// all pure functions over the rows the model already produces.

import type { BoardRow, RadarRow } from "./model.ts";
import { evPerGas } from "./hazard.ts";

export type Profile = "value" | "speed" | "risk-adjusted" | "gas-efficient" | "yield" | "composite";

export const PROFILES: Profile[] = ["composite", "value", "speed", "risk-adjusted", "gas-efficient", "yield"];

export const PROFILE_LABEL: Record<Profile, string> = {
  composite: "Composite",
  value: "Implied value",
  speed: "Launch speed",
  "risk-adjusted": "Risk adjusted",
  "gas-efficient": "Gas efficient",
  yield: "Hourly yield",
};

export interface Scored<T> {
  row: T;
  score: number;
  components: Record<string, number>;
}

export interface ScoreBounds {
  maxValue: number;
  maxEvGas: number;
  maxOdds: number;
  maxYield: number;
  maxRisk: number;
}

/** Min-max bounds so the composite is not dominated by one raw unit. */
export function boundsOf(rows: RadarRow[]): ScoreBounds {
  const b: ScoreBounds = { maxValue: 1, maxEvGas: 1, maxOdds: 1, maxYield: 1, maxRisk: 1 };
  for (const r of rows) {
    b.maxValue = Math.max(b.maxValue, r.implied_value_usd);
    b.maxEvGas = Math.max(b.maxEvGas, evPerGas(r));
    b.maxOdds = Math.max(b.maxOdds, r.token_odds);
    b.maxYield = Math.max(b.maxYield, Math.max(0, r.net_hourly_yield_usd));
    b.maxRisk = Math.max(b.maxRisk, riskScore(r));
  }
  return b;
}

/** Simple drawdown proxy: how wide the implied band is relative to the point estimate. */
export function riskScore(row: RadarRow): number {
  const mid = Math.max(1, row.implied_value_usd);
  const width = Math.max(0, row.implied_high_usd - row.implied_low_usd);
  return width / mid;
}

export function scoreValue(row: RadarRow, b: ScoreBounds): number {
  return clamp01(row.implied_value_usd / b.maxValue);
}

export function scoreSpeed(row: RadarRow, b: ScoreBounds): number {
  return clamp01(row.token_odds / b.maxOdds);
}

export function scoreGas(row: RadarRow, b: ScoreBounds): number {
  return clamp01(evPerGas(row) / b.maxEvGas);
}

export function scoreYield(row: RadarRow, b: ScoreBounds): number {
  return clamp01(Math.max(0, row.net_hourly_yield_usd) / b.maxYield);
}

export function scoreRiskAdjusted(row: RadarRow, b: ScoreBounds): number {
  const risk = 1 + riskScore(row);
  return clamp01(row.implied_value_usd / b.maxValue / risk);
}

/** Composite weights: value 30%, speed 25%, risk 20%, gas 15%, yield 10%. */
export const COMPOSITE_WEIGHTS = { value: 0.30, speed: 0.25, risk: 0.20, gas: 0.15, yield: 0.10 };

export function scoreComposite(row: RadarRow, b: ScoreBounds): number {
  const w = COMPOSITE_WEIGHTS;
  return (
    w.value * scoreValue(row, b) +
    w.speed * scoreSpeed(row, b) +
    w.risk * scoreRiskAdjusted(row, b) +
    w.gas * scoreGas(row, b) +
    w.yield * scoreYield(row, b)
  );
}

export function scoreRow(row: RadarRow, profile: Profile, b: ScoreBounds): number {
  switch (profile) {
    case "value": return scoreValue(row, b);
    case "speed": return scoreSpeed(row, b);
    case "gas-efficient": return scoreGas(row, b);
    case "yield": return scoreYield(row, b);
    case "risk-adjusted": return scoreRiskAdjusted(row, b);
    case "composite": return scoreComposite(row, b);
  }
}

export function rankRadar(rows: RadarRow[], profile: Profile): Scored<RadarRow>[] {
  const b = boundsOf(rows);
  return rows
    .map((row) => ({
      row,
      score: scoreRow(row, profile, b),
      components: {
        value: scoreValue(row, b),
        speed: scoreSpeed(row, b),
        risk: scoreRiskAdjusted(row, b),
        gas: scoreGas(row, b),
        yield: scoreYield(row, b),
      },
    }))
    .sort((x, y) => y.score - x.score || x.row.rank - y.row.rank);
}

export function rankBoard(rows: BoardRow[], profile: Profile): Scored<BoardRow>[] {
  const b = boundsFromBoard(rows);
  return rows
    .map((row) => ({
      row,
      score: scoreRow(boardAsRadar(row), profile, b),
      components: {
        value: scoreValue(boardAsRadar(row), b),
        speed: scoreSpeed(boardAsRadar(row), b),
        risk: scoreRiskAdjusted(boardAsRadar(row), b),
        gas: scoreGas(boardAsRadar(row), b),
        yield: scoreYield(boardAsRadar(row), b),
      },
    }))
    .sort((x, y) => y.score - x.score || x.row.rank - y.row.rank);
}

/** Board rows lack odds/gas/yield, so treat them as neutral on those axes. */
function boardAsRadar(row: BoardRow): RadarRow {
  const mid = row.implied_value_usd;
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: mid,
    implied_low_usd: row.implied_low_usd,
    implied_high_usd: row.implied_high_usd,
    growth_multiplier: row.model.growth_multiplier,
    patience_multiplier: row.model.patience_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
    token_odds: 0.5,
    token_odds_cohort: "unknown",
    annual_hazard: 0.06,
    est_wallets: 0,
    expected_drop_usd: 0,
    total_farm_gas_usd: 0.3,
    farm_hours: 0,
    net_hourly_yield_usd: 0,
    verdict: "MARGINAL",
    is_watchlist: false,
    farm_steps: [],
  };
}

function boundsFromBoard(rows: BoardRow[]): ScoreBounds {
  return boundsOf(rows.map(boardAsRadar));
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
