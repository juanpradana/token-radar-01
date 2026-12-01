/**
 * Peer cohort construction for protocol valuation.
 *
 * A market cap on its own says nothing about whether a protocol is expensive.
 * It becomes a valuation signal only when read against the prices the market
 * pays for genuinely comparable protocols. This module builds that comparison
 * set, reduces it to a single multiple, and reports how much the comparison
 * can be trusted.
 *
 * Comparability is deliberately coarse and three-dimensional:
 *
 *   - category  the economic engine. A DEX multiple tells you nothing about a
 *               lending market, so this filter is never relaxed;
 *   - TVL band  size. Protocols of similar TVL have similar fee capacity and
 *               face similar marginal-growth economics;
 *   - age band  maturity. The market pays up for young protocols because their
 *               price embeds growth optionality, so age is not neutral.
 *
 * Bands are multiplicative and stepped rather than continuous windows. That
 * keeps cohorts reproducible: two runs over the same universe produce exactly
 * the same membership without a tie-breaking threshold.
 *
 * Every function here is pure. No clock, no randomness, no I/O: the caller
 * supplies the universe and the "now" is already encoded in `ageDays`.
 */

/** A single protocol as seen by the valuation layer. */
export interface Protocol {
  /**
   * Stable identifier, unique within a universe. Used to exclude the target
   * from its own cohort and to break ranking ties deterministically.
   */
  id: string;

  /**
   * Economic category, for example `dex`, `lending`, `liquid-staking`.
   * Compared case-insensitively after trimming: category labels are frequently
   * re-keyed upstream, and a spurious case mismatch would silently empty a
   * cohort and leave the target valued against nothing.
   */
  category: string;

  /**
   * Total value locked in USD. Must be > 0. It is both the denominator of the
   * market-cap-to-TVL ratio and the exponent base of the log-spaced band grid,
   * so a non-positive value is a data error rather than a cheap protocol.
   */
  tvlUsd: number;

  /**
   * Circulating market capitalisation in USD. Must be >= 0: a protocol can
   * have live TVL before it has any traded float, and that is a real valuation
   * state (no price yet), not a parse failure.
   */
  marketCapUsd: number;

  /**
   * Age in days since launch. Must be >= 0. Age drives the maturity premium
   * the market is willing to pay, so a negative value would corrupt the band.
   */
  ageDays: number;
}

/** Tuning knobs for cohort construction. All fields are required and validated. */
export interface CohortConfig {
  /**
   * Cohort size below which the median multiple is treated as unreliable.
   * A median over fewer than a handful of names is dominated by whichever
   * single peer happens to be mispriced, so the builder keeps widening bands
   * until this many peers are found.
   */
  minPeers: number;

  /**
   * Hard ceiling on cohort size. Beyond this the marginal peer adds breadth
   * but dilutes comparability, and the cohort stops being a peer set and
   * becomes a sector index.
   */
  maxPeers: number;

  /**
   * Width of one TVL band as a ratio, e.g. 2 means each band spans a factor of
   * two and adjacent bands differ twofold. TVL is heavy-tailed and roughly
   * log-uniform across a universe, which is why the grid is geometric rather
   * than linear: equal-width USD buckets would put almost every protocol in a
   * single band. Must be > 1.
   */
  tvlBandRatio: number;

  /**
   * Width of one age band in days. Maturity moves on annual timescales for
   * these assets, so sub-annual bands would shred a small universe into
   * singleton cohorts without adding information. Must be > 0.
   */
  ageBandDays: number;

  /**
   * How many times the bands may be widened by one step while the cohort is
   * still under `minPeers`. Each step adds one TVL band on each side and one
   * age band on each side, so the search neighbourhood grows quadratically in
   * step count. Must be >= 0.
   */
  widenSteps: number;
}

/**
 * Default configuration, sized for a universe of a few hundred protocols.
 *
 * `minPeers: 5` is the smallest set over which a median resists one bad print.
 * `maxPeers: 25` keeps the cohort a peer set rather than a sector index.
 * `tvlBandRatio: 2` is one doubling of TVL, close enough that fee capacity is
 * comparable and wide enough to hold more than one protocol per band.
 * `ageBandDays: 365` is a year of maturity: the unit on which vesting cliffs,
 * incentive programs and product-market-fit judgements actually turn.
 * `widenSteps: 3` allows up to an eightfold TVL spread and three years of age
 * spread before the builder gives up on reaching `minPeers`.
 */
export const DEFAULT_COHORT: CohortConfig = {
  minPeers: 5,
  maxPeers: 25,
  tvlBandRatio: 2,
  ageBandDays: 365,
  widenSteps: 3,
};

/** Band key for a protocol's TVL bucket, e.g. `tvl:7`. */
export function tvlBandOf(protocol: Protocol, config: CohortConfig): string {
  return `tvl:${tvlBandIndex(protocol, config)}`;
}

/** Band key for a protocol's age bucket, e.g. `age:2`. */
export function ageBandOf(protocol: Protocol, config: CohortConfig): string {
  return `age:${ageBandIndex(protocol, config)}`;
}
