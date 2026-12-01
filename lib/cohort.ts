/**
 * Peer cohort construction for protocol valuation.
 *
 * A market cap says nothing about whether a protocol is expensive until it is
 * read against the prices the market pays for comparable protocols. This module
 * builds that comparison set, reduces it to a single multiple, and reports how
 * far the multiple can be trusted.
 *
 * Comparability is coarse and three-dimensional: category (the economic engine —
 * a DEX multiple says nothing about a lending market, so it is never relaxed),
 * TVL band (size, which sets fee capacity), and age band (maturity — the market
 * pays up for young protocols because their price embeds growth optionality).
 *
 * Bands are geometric and stepped, not continuous windows, so two runs over the
 * same universe produce identical membership with no threshold ties. Every
 * function is pure: no clock, no randomness, no I/O. The caller supplies the
 * universe, and "now" is already encoded in `ageDays`.
 */

/** A single protocol as seen by the valuation layer. */
export interface Protocol {
  /** Stable identifier, unique in a universe. Excludes the target from its own
   * cohort and breaks ranking ties deterministically. */
  id: string;

  /** Economic category, e.g. `dex`. Matched case-insensitively after trimming:
   * a spurious label mismatch would silently empty a cohort. */
  category: string;

  /** Total value locked in USD, strictly positive. Denominator of the
   * market-cap-to-TVL ratio and base of the geometric band grid, so a
   * non-positive value is a data error, not a cheap protocol. */
  tvlUsd: number;

  /** Circulating market cap in USD, non-negative: a protocol can have live TVL
   * before it has any traded float, which is a real state (no price yet). */
  marketCapUsd: number;

  /** Age in days, non-negative. Negative age would corrupt the maturity band. */
  ageDays: number;
}

/** Tuning knobs for cohort construction. All fields are required and validated. */
export interface CohortConfig {
  /** Size below which a median multiple is unreliable: over a couple of names
   * it is dominated by whichever peer happens to be mispriced. Bands widen
   * until this many peers are found. */
  minPeers: number;

  /** Hard ceiling on cohort size. Past this the marginal peer adds breadth but
   * dilutes comparability, and the peer set becomes a sector index. */
  maxPeers: number;

  /** Width of one TVL band as a ratio: 2 means one doubling per band. TVL is
   * heavy-tailed and roughly log-uniform, so the grid is geometric — equal-width
   * USD buckets would put nearly every protocol in one band. Must be > 1. */
  tvlBandRatio: number;

  /** Width of one age band in days. Maturity moves on annual timescales, so
   * sub-annual bands would shred a small universe into singleton cohorts.
   * Must be > 0. */
  ageBandDays: number;

  /** How many times bands may widen by one step while still under `minPeers`.
   * Each step adds one TVL and one age band per side, so the neighbourhood
   * grows quadratically. Must be >= 0. */
  widenSteps: number;
}

/**
 * Default configuration for a universe of a few hundred protocols.
 *
 * Five peers is the smallest set over which a median resists one bad print;
 * twenty-five keeps the cohort a peer set rather than an index. A ratio of 2 is
 * one doubling of TVL — close enough for comparable fee capacity, wide enough to
 * hold more than one protocol. A 365-day age band is the unit on which vesting
 * cliffs turn, and three widen steps allow an eightfold TVL spread.
 */
export const DEFAULT_COHORT: CohortConfig = {
  minPeers: 5,
  maxPeers: 25,
  tvlBandRatio: 2,
  ageBandDays: 365,
  widenSteps: 3,
};

/** Band key for a protocol's TVL bucket, e.g. `tvl:7`. A string so callers can
 * group a universe without touching internals, and a band stays an opaque token
 * if the grid ever changes. */
export function tvlBandOf(protocol: Protocol, config: CohortConfig): string {
  return `tvl:${tvlBandIndex(protocol, config)}`;
}

/** Band key for a protocol's age bucket, e.g. `age:2`. */
export function ageBandOf(protocol: Protocol, config: CohortConfig): string {
  return `age:${ageBandIndex(protocol, config)}`;
}

/**
 * Build the peer cohort for `target`, the way an analyst screens a comp set:
 *
 *   1. filter to the same category — never relaxed, since a cross-category
 *      multiple is not a valuation signal but a category error;
 *   2. keep only protocols in the target's exact TVL band and age band;
 *   3. if fewer than `minPeers` survive, widen both bands one step per side and
 *      retry, up to `widenSteps` times;
 *   4. if more than `maxPeers` survive, keep those nearest the target in log
 *      TVL, since size moves the multiple more than age does.
 *
 * The target is always excluded by `id`, so nothing is its own benchmark. Ties
 * among equally-distant peers break on `id`, and `universe` is never mutated.
 */
export function buildCohort(
  target: Protocol,
  universe: Protocol[],
  config: CohortConfig
): Protocol[] {
  if (!Array.isArray(universe)) throw new Error("universe must be an array");
  validateProtocol(target, "target");
  validateConfig(config);
  universe.forEach((p, i) => validateProtocol(p, `universe[${i}]`));

  const targetTvl = tvlBandIndex(target, config);
  const targetAge = ageBandIndex(target, config);
  const category = target.category.trim().toLowerCase();
  const pool = universe.filter(
    (p) => p.id !== target.id && p.category.trim().toLowerCase() === category
  );

  // Each step re-filters the whole pool, so the result is always the tightest
  // band that reaches minPeers, not an accumulation of separately-selected
  // shells.
  let cohort: Protocol[] = [];
  for (let step = 0; step <= config.widenSteps; step++) {
    cohort = pool.filter(
      (p) =>
        Math.abs(tvlBandIndex(p, config) - targetTvl) <= step &&
        Math.abs(ageBandIndex(p, config) - targetAge) <= step
    );
    if (cohort.length >= config.minPeers) break;
  }

  if (cohort.length > config.maxPeers) {
    const logTarget = Math.log(target.tvlUsd);
    // Nearest-first in log space: half the target's TVL is as far as twice it,
    // which matches how the bands themselves are shaped.
    cohort = [...cohort]
      .sort((a, b) => {
        const da = Math.abs(Math.log(a.tvlUsd) - logTarget);
        const db = Math.abs(Math.log(b.tvlUsd) - logTarget);
        return da !== db ? da - db : a.id.localeCompare(b.id);
      })
      .slice(0, config.maxPeers);
  }

  return cohort;
}

/**
 * Median of a numeric array, or `NaN` when there is nothing to average.
 *
 * The median rather than the mean is the benchmark statistic because valuation
 * multiples are heavy-tailed: one meme-priced protocol at 400x TVL would drag a
 * mean far above anything the peer set actually describes. The input is not
 * mutated.
 */
export function cohortMedian(values: number[]): number {
  if (!Array.isArray(values) || values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Value the target against its cohort on the market-cap-to-TVL ratio, the price
 * the market pays per dollar of locked value.
 *
 * `marketCapToTvl` is the target's ratio, `medianMarketCapToTvl` the peer
 * benchmark, and `multiple` the first over the second: above 1 means the target
 * is priced richer than its peers, below 1 cheaper.
 *
 * Division by zero is guarded rather than thrown. An empty cohort yields a `NaN`
 * median, and a zero median makes the multiple meaningless, so `multiple` is
 * `NaN` and callers must read that as "not priceable against peers".
 */
export function peerMultipleOf(
  target: Protocol,
  cohort: Protocol[]
): {
  marketCapToTvl: number;
  medianMarketCapToTvl: number;
  multiple: number;
} {
  if (!Array.isArray(cohort)) throw new Error("cohort must be an array");
  validateProtocol(target, "target");
  cohort.forEach((p, i) => validateProtocol(p, `cohort[${i}]`));

  const marketCapToTvl = target.marketCapUsd / target.tvlUsd;
  const medianMarketCapToTvl = cohortMedian(
    cohort.map((p) => p.marketCapUsd / p.tvlUsd)
  );
  const multiple =
    Number.isFinite(medianMarketCapToTvl) && medianMarketCapToTvl !== 0
      ? marketCapToTvl / medianMarketCapToTvl
      : NaN;

  return { marketCapToTvl, medianMarketCapToTvl, multiple };
}

/**
 * How far the cohort can be trusted as a benchmark.
 *
 * `adequate` restates the `minPeers` test so a thin cohort can be reported with
 * a caveat instead of quietly used. The dispersions are coefficients of
 * variation (standard deviation over mean): a cohort that only reached
 * `minPeers` after several widen steps shows high `tvlDispersion` or
 * `ageDispersion`, and its multiple deserves less weight than one drawn from a
 * tight band. An empty cohort yields `NaN` for both.
 */
export function cohortQuality(
  cohort: Protocol[],
  config: CohortConfig
): {
  size: number;
  adequate: boolean;
  tvlDispersion: number;
  ageDispersion: number;
} {
  if (!Array.isArray(cohort)) throw new Error("cohort must be an array");
  cohort.forEach((p, i) => validateProtocol(p, `cohort[${i}]`));
  validateConfig(config);

  return {
    size: cohort.length,
    adequate: cohort.length >= config.minPeers,
    tvlDispersion: coefficientOfVariation(cohort.map((p) => p.tvlUsd)),
    ageDispersion: coefficientOfVariation(cohort.map((p) => p.ageDays)),
  };
}

/* ---------- internal helpers ---------- */

/** Index of the TVL band containing `p`; bands are `tvlBandRatio`-wide. */
function tvlBandIndex(p: Protocol, config: CohortConfig): number {
  return Math.floor(Math.log(p.tvlUsd) / Math.log(config.tvlBandRatio));
}

/** Index of the age band containing `p`, counted in whole `ageBandDays`. */
function ageBandIndex(p: Protocol, config: CohortConfig): number {
  return Math.floor(p.ageDays / config.ageBandDays);
}

/** Standard deviation over mean, or `NaN` where it is undefined. */
function coefficientOfVariation(values: number[]): number {
  if (values.length === 0) return NaN;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  if (mean === 0) return NaN;
  const variance =
    values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

/** Require a finite number above (or at) the bound. */
function requireNumber(
  value: unknown,
  label: string,
  bound: number,
  inclusive: boolean
): void {
  const ok =
    typeof value === "number" &&
    Number.isFinite(value) &&
    (inclusive ? value >= bound : value > bound);
  if (!ok)
    throw new Error(
      `${label} must be a finite number ${inclusive ? ">=" : ">"} ${bound}`
    );
}

/** Require an integer at or above the bound. */
function requireInt(value: unknown, label: string, bound: number): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < bound)
    throw new Error(`${label} must be an integer >= ${bound}`);
}

function validateProtocol(p: Protocol, label: string): void {
  if (!p || typeof p !== "object") throw new Error(`${label} must be an object`);
  if (typeof p.id !== "string" || p.id === "")
    throw new Error(`${label}.id must be a non-empty string`);
  if (typeof p.category !== "string" || p.category.trim() === "")
    throw new Error(`${label}.category must be a non-empty string`);
  requireNumber(p.tvlUsd, `${label}.tvlUsd`, 0, false);
  requireNumber(p.marketCapUsd, `${label}.marketCapUsd`, 0, true);
  requireNumber(p.ageDays, `${label}.ageDays`, 0, true);
}

function validateConfig(c: CohortConfig): void {
  if (!c || typeof c !== "object") throw new Error("config must be an object");
  requireInt(c.minPeers, "minPeers", 1);
  requireInt(c.maxPeers, "maxPeers", c.minPeers);
  requireNumber(c.tvlBandRatio, "tvlBandRatio", 1, false);
  requireNumber(c.ageBandDays, "ageBandDays", 0, false);
  requireInt(c.widenSteps, "widenSteps", 0);
}
