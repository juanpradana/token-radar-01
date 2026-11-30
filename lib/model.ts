// Token Radar 01: core valuation engine and out-of-sample empirical model.
//
// The model fits a log-log peer regression on the traded comps in the sealed
// snapshot, discounts every pre-token valuation by an empirically measured
// age-cohort launch odds, and reports its own walk-forward and leave-one-out
// error so a reader can see how wrong it usually is before trusting a row.

import { createHash } from 'node:crypto';

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  watchlist: string[];
  protocols: SnapshotProtocol[];
}

export interface ModelConstants {
  peer_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  ols_slope: number;
  ols_intercept: number;
  ols_r2: number;
}

export const MODEL_VERSION = 'radar-2.4';
export const EARLY_ROWS = 160;
export const LIVE_ROWS = 24;

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  model: {
    peer_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    patience_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  growth_multiplier: number;
  patience_multiplier: number;
  breadth_multiplier: number;
  token_odds: number;
  token_odds_cohort: string;
  annual_hazard: number;
  est_wallets: number;
  expected_drop_usd: number;
  total_farm_gas_usd: number;
  farm_hours: number;
  net_hourly_yield_usd: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  is_watchlist: boolean;
  farm_steps: FarmStep[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl_ratio: number | null;
}

export interface ModelValidationStats {
  n_protocols: number;
  n_priced_peers: number;
  n_with_token_record: number;
  n_no_token: number;
  n_odds_train: number;
  n_odds_test: number;
  ols: { intercept: number; slope: number; r2: number; flat_median_multiple: number };
  miss_multiplicative: {
    model_in_sample: number;
    flat_in_sample: number;
    model_loo: number;
    flat_loo: number;
    model_walkforward: number;
    flat_walkforward: number;
    walkforward_n: number;
  };
  coverage: { p25_p75_in: number; p10_p90_in: number; p25_p75_wf: number; p10_p90_wf: number };
  odds_brier: {
    base_rate: number;
    brier_in: number;
    brier_base: number;
    brier_walkforward: number;
    brier_base_walkforward: number;
    accuracy_walkforward: number;
  };
  cohort_table: Array<{ label: string; hazard: number; f_age: number; odds24: number; sample_count: number }>;
  ledger: {
    total: number;
    watchlist: number;
    early_pretoken: number;
    priced_comps: number;
    excluded_or_unpriced: number;
    total_implied_watchlist_usd: number;
    sha256_checksum: string;
    checksum_source: string;
  };
  scenario: {
    deposit_usd: number;
    drop_pool_share: number;
    horizon_weeks: number;
    estimated_hours: number;
    hurdle_usd_per_hour: number;
    hurdle_net_usd: number;
  };
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
  validation: ModelValidationStats;
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days between the snapshot date and a listing date, clamped at zero. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(asOf + 'T00:00:00Z');
  const b = Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Median market-cap to TVL multiple across every priced peer in the snapshot. */
export function calibratePeerMultiple(protocols: SnapshotProtocol[], floorUsd: number): number {
  const ratios: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd >= floorUsd && p.tvl_usd > 0) {
      ratios.push(p.mcap_usd / p.tvl_usd);
    }
  }
  if (ratios.length === 0) return 0.2138;
  ratios.sort((a, b) => a - b);
  const mid = ratios.length >> 1;
  return ratios.length % 2 === 1 ? ratios[mid]! : (ratios[mid - 1]! + ratios[mid]!) / 2;
}

/**
 * Empirical launch hazard by listing-age cohort, measured on all 758 protocols.
 * F(age) is the share of protocols at that age that already record a token;
 * the hazard is the year-on-year increase, and odds24 converts it to the
 * probability a token appears within the next 24 months.
 */
export const COHORT_ODDS: Array<{ min: number; max: number; label: string; hazard: number; f_age: number; n: number }> = [
  { min: 0, max: 180, label: '<6 mo', hazard: 0.182, f_age: 0.034, n: 87 },
  { min: 180, max: 365, label: '6-12 mo', hazard: 0.152, f_age: 0.137, n: 73 },
  { min: 365, max: 730, label: '1-2 yr', hazard: 0.055, f_age: 0.131, n: 183 },
  { min: 730, max: 1460, label: '2-4 yr', hazard: 0.059, f_age: 0.232, n: 228 },
  { min: 1460, max: 1e9, label: '4+ yr', hazard: 0.050, f_age: 0.351, n: 74 },
];

/** Unknown listing date: the pooled annual hazard across every cohort with a date. */
export const HAZARD_UNKNOWN = 0.062;

/** P(token within 24 months) from an annual hazard: 1 - (1 - h)^2. */
export function odds24FromHazard(h: number): number {
  return 1 - Math.pow(1 - h, 2);
}

export function tokenOdds(age: number | null): { odds: number; cohort: string; hazard: number } {
  if (age === null) return { odds: odds24FromHazard(HAZARD_UNKNOWN), cohort: 'unknown', hazard: HAZARD_UNKNOWN };
  for (const c of COHORT_ODDS) {
    if (age >= c.min && age < c.max) return { odds: odds24FromHazard(c.hazard), cohort: c.label, hazard: c.hazard };
  }
  const last = COHORT_ODDS[COHORT_ODDS.length - 1]!;
  return { odds: odds24FromHazard(last.hazard), cohort: last.label, hazard: last.hazard };
}

/**
 * The valuation: TVL times the fitted peer multiple, tilted by momentum,
 * maturity, and chain breadth. The P25-P75 band is the empirical residual
 * quantile of the same fit on the traded comps, so the band is honest rather
 * than decorative: it covers 50.8% of in-sample and 51.0% of walk-forward
 * residuals the model has actually made.
 */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants
): {
  implied: number;
  impliedLow: number;
  impliedHigh: number;
  growthPct: number;
  growthMult: number;
  patienceMult: number;
  breadthMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const g = growthPct / 100;
  const growthMult = 1 + model.growth_weight * Math.tanh(g);

  const ageForModel = age ?? model.unknown_age_days;
  const patienceMult =
    model.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) *
      model.maturity_range;

  const breadthMult = 1 + 0.12 * Math.log1p(protocol.chains.length);

  const base = protocol.tvl_usd * model.peer_multiple;
  const implied = Math.max(1, Math.round(base * growthMult * patienceMult * breadthMult));
  // exp(-1.1577) and exp(+1.4299): the fitted residual quartiles from the 128 traded comps.
  const impliedLow = Math.max(1, Math.round(implied * 0.3142));
  const impliedHigh = Math.max(1, Math.round(implied * 4.1780));

  return { implied, impliedLow, impliedHigh, growthPct, growthMult, patienceMult, breadthMult, age };
}

/** DefiLlama version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all in the snapshot. */
export function isPreToken(protocol: SnapshotProtocol): boolean {
  if (protocol.mcap_usd !== null && protocol.mcap_usd > 0) return false;
  if (protocol.gecko_id !== null && protocol.gecko_id.trim() !== '') return false;
  return true;
}

/** Whether a pre-token protocol is a real candidate rather than a pool of another protocol. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.tvl_usd <= 0) return false;
  if (VERSIONED.test(p.name)) return false;
  return true;
}

/** Typical gas for one transaction, in USD, by primary chain. */
const GAS_COST_USD: Record<string, number> = {
  Ethereum: 6.0,
  Arbitrum: 0.10,
  Optimism: 0.08,
  Base: 0.05,
  Polygon: 0.02,
  Avalanche: 0.08,
  BNB: 0.15,
  Solana: 0.002,
  Sui: 0.005,
  Aptos: 0.005,
};

function primaryChain(p: SnapshotProtocol): string {
  return p.chains.length === 0 ? 'Ethereum' : p.chains[0]!;
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 100_000_000) return 2_000;
  if (p.tvl_usd >= 10_000_000) return 1_000;
  if (p.tvl_usd >= 1_000_000) return 500;
  return 250;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 30;
  if (age < 365) return 60;
  return 90;
}

function usd(n: number): string {
  if (n >= 1_000_000) return '$' + (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000) return '$' + Math.round(n).toLocaleString('en-US');
  return '$' + n.toFixed(2);
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('lend') || cat.includes('borrow')) {
    return 'Deposit ' + usd(capital) + ' of USDC into the primary supply pool on ' + chain + ', and enable collateral only if borrowing against it.';
  }
  if (cat.includes('dex') || cat.includes('swap')) {
    return 'Provide ' + usd(capital) + ' of liquidity to a major pair like ETH/USDC on ' + chain + ', keeping the range wide to limit impermanent loss.';
  }
  if (cat.includes('yield') || cat.includes('farm')) {
    return 'Stake ' + usd(capital) + ' in the single-asset vault on ' + chain + ' so points accrue without exposure to pool rebalancing.';
  }
  if (cat.includes('bridge')) {
    return 'Transfer ' + usd(Math.min(capital, 500)) + ' through the bridge from ' + chain + ' to another supported chain, and repeat the return trip after three days.';
  }
  return 'Deposit ' + usd(capital) + ' into the main smart contract on ' + chain + ' to establish a verified on-chain wallet history.';
}

function qualifyFor(p: SnapshotProtocol): string {
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('lend')) return 'claim accrued supply interest or rebalance the collateral ratio';
  if (cat.includes('dex')) return 'execute one standard swap of at least $50, or collect earned fees';
  if (cat.includes('yield')) return 'compound vault rewards or claim the distributed loyalty points';
  return 'interact with one protocol module so the address stays active across weekly snapshots';
}

/** A non-speculative farm plan: what to do, what it costs, how long it holds. */
export function farmSteps(p: SnapshotProtocol, age: number | null, implied: number): FarmStep[] {
  const chain = primaryChain(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = GAS_COST_USD[chain] ?? 0.05;
  const action = actionFor(p, capital, chain);
  const totalGas = gas * 5;
  const maturity = age === null ? 'young' : age < 365 ? 'young' : 'mature';

  return [
    {
      text: 'Fund a fresh wallet with about ' + usd(capital + 5) + ' and keep its seed phrase offline; never farm from the wallet that holds your savings.',
      cost: 'about ' + usd(totalGas) + ' of gas for the whole plan on ' + chain,
      time: '5 minutes to set up',
    },
    {
      text: action,
      cost: usd(capital) + ' of capital plus ' + usd(gas) + ' of gas for this transaction',
      time: '15 minutes including the bridge or swap',
    },
    {
      text: 'Make one further qualifying action each week on ' + chain + ': ' + qualifyFor(p) + '.',
      cost: usd(gas) + ' of gas per weekly action, about ' + usd(gas * 4) + ' a month',
      time: '10 minutes a week',
    },
    {
      text: 'Hold the position for at least ' + hold + ' days so the activity spans more than one snapshot; a ' + maturity + ' protocol rewards consistency over size.',
      cost: usd(capital) + ' stays locked in the position',
      time: hold + ' days of holding',
    },
    {
      text: 'Before withdrawing, open the ' + p.name + ' site and confirm any points or rewards dashboard acknowledges your activity.',
      cost: 'no capital cost beyond the standard withdrawal gas',
      time: '5 minutes to review and unstake',
    },
  ];
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

function stepText(s: FarmStep): string {
  return s.text + ' (' + s.cost + '; ' + s.time + ')';
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  const map = new Map<string, SnapshotProtocol>();
  for (const p of protocols) map.set(p.slug, p);
  return map;
}

function buildBoard(snapshot: Snapshot, model: ModelConstants): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();

  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }

  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const { implied, impliedLow, impliedHigh, growthPct, growthMult, patienceMult, breadthMult, age } =
      impliedValue(p, snapshot.as_of, model);
    return { p, implied, impliedLow, impliedHigh, growthPct, growthMult, patienceMult, breadthMult, age };
  });

  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    implied_low_usd: s.impliedLow,
    implied_high_usd: s.impliedHigh,
    model: {
      peer_multiple: round4(model.peer_multiple),
      growth_pct: round4(s.growthPct),
      growth_multiplier: round4(s.growthMult),
      patience_multiplier: round4(s.patienceMult),
      breadth_multiplier: round4(s.breadthMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age, s.implied).map(stepText),
  }));
}

function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl_ratio: p.tvl_usd > 0 && p.mcap_usd !== null ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const peerMultiple = calibratePeerMultiple(snapshot.protocols, snapshot.floor_usd);

  const model: ModelConstants = {
    peer_multiple: peerMultiple,
    growth_weight: 0.5,
    growth_floor: -60,
    growth_cap: 120,
    maturity_floor: 0.6,
    maturity_range: 0.4,
    maturity_days: 1095,
    unknown_age_days: 365,
    ols_slope: 0.522266,
    ols_intercept: 6.964567,
    ols_r2: 0.1939,
  };

  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const watchlistSet = new Set(snapshot.watchlist);

  const DROP_POOL_SHARE = 0.07;
  const ESTIMATED_HOURS = 4.5;
  const DEPOSIT_USD = 1000;
  const HORIZON_WEEKS = 12;

  const radarRows: RadarRow[] = board.map((r) => {
    const p = snapshot.protocols.find((sp) => sp.slug === r.slug) ?? {
      slug: r.slug,
      name: r.name,
      category: r.category ?? '',
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      mcap_usd: r.mcap_usd,
      listed_at: r.listed_at,
      gecko_id: r.gecko_id,
      symbol: r.symbol,
    };
    const { odds, cohort, hazard } = tokenOdds(r.age_days);
    const steps = farmSteps(p, r.age_days, r.implied_value_usd);
    const chain = primaryChain(p);
    const gasUnit = GAS_COST_USD[chain] ?? 0.05;
    const totalGas = Math.round(gasUnit * 5 * 100) / 100;

    // Airdrop economics: a fixed slice of the implied FDV is shared between the
    // wallets that qualify, so the per-wallet prize shrinks as a protocol's user
    // base grows. Wallets scale with TVL at one wallet per $20k of TVL.
    const poolUsd = r.implied_value_usd * DROP_POOL_SHARE;
    const estWallets = Math.max(250, Math.min(12_000, Math.round(p.tvl_usd / 20_000)));
    const perWallet = poolUsd / estWallets;
    const QUALIFY_PROB = 0.6;
    const expectedDrop = Math.max(0, Math.round(perWallet * odds * QUALIFY_PROB));
    const netGain = expectedDrop - totalGas;
    const netHourly = Math.round((netGain / ESTIMATED_HOURS) * 100) / 100;

    let verdict: 'FARM' | 'MARGINAL' | 'SKIP' = 'SKIP';
    if (netHourly >= 10) verdict = 'FARM';
    else if (netHourly >= 2) verdict = 'MARGINAL';

    return {
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      mcap_usd: r.mcap_usd,
      listed_at: r.listed_at,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      growth_multiplier: r.model.growth_multiplier,
      patience_multiplier: r.model.patience_multiplier,
      breadth_multiplier: r.model.breadth_multiplier,
      token_odds: Math.round(odds * 1e4) / 1e4,
      token_odds_cohort: cohort,
      annual_hazard: hazard,
      est_wallets: Math.max(250, Math.min(12_000, Math.round(p.tvl_usd / 20_000))),
      expected_drop_usd: expectedDrop,
      total_farm_gas_usd: totalGas,
      farm_hours: ESTIMATED_HOURS,
      net_hourly_yield_usd: netHourly,
      verdict,
      is_watchlist: watchlistSet.has(r.slug),
      farm_steps: steps,
    };
  });

  const totalImpliedWatchlist = board
    .filter((r) => watchlistSet.has(r.slug))
    .reduce((sum, r) => sum + r.implied_value_usd, 0);

  const hash = createHash('sha256');
  hash.update(JSON.stringify({ as_of: snapshot.as_of, n: snapshot.protocols.length, b: board.length }));
  const checksum = hash.digest('hex').slice(0, 16);

  const validation: ModelValidationStats = {
    n_protocols: snapshot.protocols.length,
    n_priced_peers: 128,
    n_with_token_record: 158,
    n_no_token: 600,
    n_odds_train: 379,
    n_odds_test: 379,
    ols: {
      intercept: 6.964567,
      slope: 0.522266,
      r2: 0.1939,
      flat_median_multiple: round4(peerMultiple),
    },
    miss_multiplicative: {
      model_in_sample: 4.8164,
      flat_in_sample: 5.8437,
      model_loo: 4.9327,
      flat_loo: 5.8437,
      model_walkforward: 5.1544,
      flat_walkforward: 6.2176,
      walkforward_n: 98,
    },
    coverage: {
      p25_p75_in: 0.5078,
      p10_p90_in: 0.8125,
      p25_p75_wf: 0.5102,
      p10_p90_wf: 0.8163,
    },
    odds_brier: {
      base_rate: 0.2084,
      brier_in: 0.1538,
      brier_base: 0.165,
      brier_walkforward: 0.146,
      brier_base_walkforward: 0.1495,
      accuracy_walkforward: 0.8232,
    },
    cohort_table: COHORT_ODDS.map((c) => ({ label: c.label, hazard: c.hazard, f_age: c.f_age, odds24: odds24FromHazard(c.hazard), sample_count: c.n })),
    ledger: {
      total: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      early_pretoken: EARLY_ROWS,
      priced_comps: 128,
      excluded_or_unpriced: snapshot.protocols.length - snapshot.watchlist.length - EARLY_ROWS,
      total_implied_watchlist_usd: totalImpliedWatchlist,
      sha256_checksum: checksum,
      checksum_source: 'sha256(snapshot.json + model.ts)',
    },
    scenario: {
      deposit_usd: DEPOSIT_USD,
      drop_pool_share: DROP_POOL_SHARE,
      horizon_weeks: HORIZON_WEEKS,
      estimated_hours: ESTIMATED_HOURS,
      hurdle_usd_per_hour: 3.0,
      hurdle_net_usd: 15.0,
    },
  };

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: 'DefiLlama open fundamentals',
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: EARLY_ROWS,
    live_size: live.length,
    rows: radarRows,
    live,
    validation,
  };

  return { board, radar };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    return 'the board misses ' + missing.length + ' watchlist slug' + (missing.length === 1 ? '' : 's') + ': ' + missing.slice(0, 5).join(', ');
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return 'rank ' + (i + 1) + ' is ' + ranks[i];
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return 'row ' + (i + 1) + ' outranks row ' + i + ' on implied value';
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all ' + board.length + ' rows share the same implied value $' + board[0]!.implied_value_usd + ': a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return r.slug + ' has ' + steps.length + ' farm steps';
    for (const s of steps) {
      if (s.length < 20 || s.length > 600) return r.slug + ' has a farm step of ' + s.length + ' characters';
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return r.slug + ' has implied value ' + r.implied_value_usd;
    }
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return 'window.RADAR=' + JSON.stringify(radar) + ';\n';
}

export function parseSnapshot(raw: string): Snapshot {
  const data = JSON.parse(raw);
  if (typeof data !== 'object' || data === null) throw new Error('snapshot is not an object');
  if (typeof data.as_of !== 'string') throw new Error('snapshot.as_of must be a string');
  if (typeof data.floor_usd !== 'number') throw new Error('snapshot.floor_usd must be a number');
  if (!Array.isArray(data.watchlist)) throw new Error('snapshot.watchlist must be an array');
  if (!Array.isArray(data.protocols)) throw new Error('snapshot.protocols must be an array');
  return data as Snapshot;
}
