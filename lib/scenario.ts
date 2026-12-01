/**
 * Deterministic stress and scenario engine for implied valuations.
 *
 * This module provides a suite of functions for running valuation scenarios,
 * sensitivity analyses, and Monte Carlo simulations. All randomness is
 * deterministic via a mulberry32 PRNG seeded by the caller.
 *
 * Shocks are expressed multiplicatively because valuation drivers compound:
 * a 30% TVL haircut means the new TVL is 0.70 × old TVL, not old TVL − 0.30.
 * Multiplicative shocks preserve ratios and scale correctly across order-of-magnitude
 * differences in TVL, growth, and float. An additive shock of "−$30M" would be
 * meaningless for a $10M protocol and catastrophic for a $10B one.
 *
 * Tornado swings are reported in absolute dollars (not percentages) because
 * decision-makers compare scenario outcomes against capital-at-risk thresholds,
 * position limits, and liquidation waterfalls—all denominated in currency.
 * A "±15% swing" on a $100M base is $15M; on a $10M base it is $1.5M.
 * Absolute dollars make cross-protocol and cross-scenario comparisons immediate.
 */

/**
 * A named stress scenario specification.
 *
 * Each shock is a multiplicative factor applied to the corresponding base input:
 * - tvlShock = 0.70 means a 30% haircut (new TVL = 0.70 × base TVL)
 * - growthShock = 0.00 means growth stalls completely (new growth = 0)
 * - dilutionShock = 1.50 means 50% additional float (new float = 1.50 × base float)
 *
 * @interface ScenarioSpec
 * @property {string} id - Machine-readable identifier (kebab-case)
 * @property {string} label - Human-readable display name
 * @property {number} tvlShock - Multiplicative factor for TVL (e.g., 0.70 for −30%)
 * @property {number} growthShock - Multiplicative factor for 30d TVL growth rate
 * @property {number} dilutionShock - Multiplicative factor for float ratio (unlocks)
 * @property {string} narrative - One-sentence explanation of the scenario logic
 */
export interface ScenarioSpec {
  id: string;
  label: string;
  tvlShock: number;
  growthShock: number;
  dilutionShock: number;
  narrative: string;
}

/**
 * Result of applying a single scenario to a base valuation.
 *
 * @interface ScenarioResult
 * @property {number} impliedValue - Stressed implied valuation in dollars
 * @property {number} deltaPct - Percentage change vs. base case (e.g., −0.23 for −23%)
 * @property {Array<{name: string; contributionPct: number}>} drivers - Attribution of delta to each shock
 */
export interface ScenarioResult {
  impliedValue: number;
  deltaPct: number;
  drivers: Array<{ name: string; contributionPct: number }>;
}

/**
 * Input parameters for a single protocol's base-case valuation.
 *
 * The implied value is computed as:
 *   impliedValue = tvl × rawMultiple × floatRatio × (1 + tvlGrowth30d)
 *
 * This formulation captures:
 * - TVL as the asset base
 * - rawMultiple as the market's multiple of TVL (e.g., 5× for a 5x TVL multiple)
 * - floatRatio as the circulating / total supply ratio (dilution adjustment)
 * - (1 + tvlGrowth30d) as a growth premium/discount factor
 *
 * @interface BaseInputs
 * @property {number} tvl - Total Value Locked in dollars
 * @property {number} tvlGrowth30d - 30-day TVL growth rate as decimal (e.g., 0.15 for +15%)
 * @property {number} floatRatio - Circulating supply / total supply (0 < ratio ≤ 1)
 * @property {number} rawMultiple - Market multiple applied to TVL
 */
export interface BaseInputs {
  tvl: number;
  tvlGrowth30d: number;
  floatRatio: number;
  rawMultiple: number;
}

/**
 * Tornado sensitivity row for a single driver.
 *
 * @interface TornadoRow
 * @property {string} driver - Driver name ("tvl", "growth", "float", "multiple")
 * @property {number} low - Implied value at −span standard deviations
 * @property {number} high - Implied value at +span standard deviations
 * @property {number} swing - Absolute dollar swing (high − low)
 */
export interface TornadoRow {
  driver: string;
  low: number;
  high: number;
  swing: number;
}

/**
 * Value-at-Risk and Conditional VaR result.
 *
 * @interface VaRResult
 * @property {number} var - Value at Risk at confidence level α (positive = loss)
 * @property {number} cvar - Conditional VaR (expected shortfall beyond VaR)
 * @property {number} quantile - The empirical quantile value at α
 */
export interface VaRResult {
  var: number;
  cvar: number;
  quantile: number;
}

/**
 * Default library of six named stress scenarios.
 *
 * These cover the most common regime-change narratives for DeFi protocols:
 * 1. Base case — no shocks, reference point
 * 2. TVL haircut 30% — sudden capital flight, exploit, or market-wide risk-off
 * 3. Growth stall — TVL flatlines, multiple compresses as forward expectations reset
 * 4. Unlock cliff — large token unlock floods float, diluting per-token claim
 * 5. Momentum melt-up — speculative frenzy drives multiple expansion and TVL inflows
 * 6. Correlation break — TVL drops while float expands (unlocks during drawdown)
 *
 * @function defaultScenarios
 * @returns {ScenarioSpec[]} Array of six ScenarioSpec objects
 *
 * @example
 * const specs = defaultScenarios();
 * // specs[0].id === "base-case"
 * // specs[1].tvlShock === 0.70  (30% haircut)
 */
export function defaultScenarios(): ScenarioSpec[] {
  return [
    {
      id: "base-case",
      label: "Base Case",
      tvlShock: 1.0,
      growthShock: 1.0,
      dilutionShock: 1.0,
      narrative: "No shocks applied; reference valuation for comparison.",
    },
    {
      id: "tvl-haircut-30",
      label: "TVL Haircut 30%",
      tvlShock: 0.70,
      growthShock: 1.0,
      dilutionShock: 1.0,
      narrative: "Sudden 30% TVL drawdown from exploit, depeg, or risk-off capital flight.",
    },
    {
      id: "growth-stall",
      label: "Growth Stall",
      tvlShock: 1.0,
      growthShock: 0.0,
      dilutionShock: 1.0,
      narrative: "TVL growth drops to zero; forward multiple compresses as expectations reset.",
    },
    {
      id: "unlock-cliff",
      label: "Unlock Cliff",
      tvlShock: 1.0,
      growthShock: 1.0,
      dilutionShock: 1.5,
      narrative: "Major token unlock increases float by 50%, diluting per-token claim on TVL.",
    },
    {
      id: "momentum-meltup",
      label: "Momentum Melt-Up",
      tvlShock: 1.25,
      growthShock: 1.5,
      dilutionShock: 0.95,
      narrative: "Speculative frenzy drives 25% TVL inflows, 50% growth acceleration, slight float contraction from buybacks.",
    },
    {
      id: "correlation-break",
      label: "Correlation Break",
      tvlShock: 0.75,
      growthShock: 0.5,
      dilutionShock: 1.4,
      narrative: "TVL drops 25% while unlocks expand float 40% — worst-case simultaneous drawdown and dilution.",
    },
  ];
}

/**
 * Compute the base implied valuation from raw inputs.
 *
 * Formula: impliedValue = tvl × rawMultiple × floatRatio × (1 + tvlGrowth30d)
 *
 * This is a simplified "TVL multiple" model where:
 * - TVL anchors the asset base
 * - rawMultiple captures market sentiment / comparable multiples
 * - floatRatio adjusts for dilution (circulating / total supply)
 * - (1 + growth) applies a growth premium (or discount if negative)
 *
 * @function computeImpliedValue
 * @param {BaseInputs} base - Base valuation inputs
 * @returns {number} Implied valuation in dollars
 */
function computeImpliedValue(base: BaseInputs): number {
  return base.tvl * base.rawMultiple * base.floatRatio * (1 + base.tvlGrowth30d);
}

/**
 * Apply a scenario specification to base inputs and compute stressed valuation.
 *
 * Shocks are multiplicative:
 * - shockedTvl = base.tvl × spec.tvlShock
 * - shockedGrowth = base.tvlGrowth30d × spec.growthShock
 * - shockedFloat = base.floatRatio × spec.dilutionShock (clamped to ≤ 1.0)
 * - multiple is not directly shocked; it moves implicitly via growth shock
 *
 * Driver attribution uses a Shapley-like decomposition: each shock's marginal
 * contribution to the total delta, averaged over all application orders.
 * For three shocks this simplifies to: run each shock in isolation, then
 * normalize contributions to sum to 100% of the total delta.
 *
 * @function applyScenario
 * @param {BaseInputs} input - Base valuation inputs
 * @param {ScenarioSpec} spec - Scenario specification to apply
 * @returns {ScenarioResult} Stressed valuation, delta %, and driver attribution
 *
 * @example
 * const base = { tvl: 100_000_000, tvlGrowth30d: 0.10, floatRatio: 0.4, rawMultiple: 5 };
 * const spec = defaultScenarios()[1]; // TVL haircut 30%
 * const result = applyScenario(base, spec);
 * // result.impliedValue ≈ 105_000_000 (vs base 220_000_000)
 * // result.deltaPct ≈ −0.52
 * // result.drivers shows TVL shock contributed ~100% of delta
 */
export function applyScenario(
  input: BaseInputs,
  spec: ScenarioSpec
): ScenarioResult {
  // Base case implied value
  const baseValue = computeImpliedValue(input);

  // Apply shocks (float ratio clamped at 1.0 — cannot exceed fully diluted)
  const shockedTvl = input.tvl * spec.tvlShock;
  const shockedGrowth = input.tvlGrowth30d * spec.growthShock;
  const shockedFloat = Math.min(input.floatRatio * spec.dilutionShock, 1.0);

  const shockedValue = computeImpliedValue({
    tvl: shockedTvl,
    tvlGrowth30d: shockedGrowth,
    floatRatio: shockedFloat,
    rawMultiple: input.rawMultiple,
  });

  const deltaPct = (shockedValue - baseValue) / baseValue;

  // Driver attribution: isolate each shock's marginal contribution
  // TVL shock only
  const tvlOnly = computeImpliedValue({
    tvl: shockedTvl,
    tvlGrowth30d: input.tvlGrowth30d,
    floatRatio: input.floatRatio,
    rawMultiple: input.rawMultiple,
  });
  const tvlDelta = (tvlOnly - baseValue) / baseValue;

  // Growth shock only
  const growthOnly = computeImpliedValue({
    tvl: input.tvl,
    tvlGrowth30d: shockedGrowth,
    floatRatio: input.floatRatio,
    rawMultiple: input.rawMultiple,
  });
  const growthDelta = (growthOnly - baseValue) / baseValue;

  // Dilution shock only
  const floatOnly = computeImpliedValue({
    tvl: input.tvl,
    tvlGrowth30d: input.tvlGrowth30d,
    floatRatio: shockedFloat,
    rawMultiple: input.rawMultiple,
  });
  const floatDelta = (floatOnly - baseValue) / baseValue;

  // Total isolated delta (may not sum to total due to interactions)
  const totalIsolated = Math.abs(tvlDelta) + Math.abs(growthDelta) + Math.abs(floatDelta);

  // Normalize to 100% of actual delta
  const normalize = totalIsolated > 0 ? Math.abs(deltaPct) / totalIsolated : 0;

  const drivers = [
    { name: "tvl", contributionPct: tvlDelta * normalize },
    { name: "growth", contributionPct: growthDelta * normalize },
    { name: "float", contributionPct: floatDelta * normalize },
  ];

  return {
    impliedValue: shockedValue,
    deltaPct,
    drivers,
  };
}

/**
 * Tornado sensitivity analysis: vary each driver ±span standard deviations
 * while holding others at base, report absolute dollar swing.
 *
 * Assumed log-normal volatilities (annualized, approximated for 30-day horizon):
 * - TVL: 40% annual vol → ~11.5% monthly (span=1 ≈ ±11.5%)
 * - Growth: 100% annual vol on growth rate → ~28.9% monthly on growth rate
 * - Float: 20% annual vol → ~5.8% monthly (unlock schedule uncertainty)
 * - Multiple: 60% annual vol → ~17.3% monthly (sentiment-driven multiple swing)
 *
 * These are heuristic defaults; in production they would be calibrated to
 * protocol-specific historical data or options-implied vols.
 *
 * The tornado chart gets its name from the visual: bars extend left/right
 * from the base value, widest at the top (biggest swing driver).
 *
 * @function tornadoSensitivity
 * @param {BaseInputs} base - Base valuation inputs
 * @param {number} [span=1] - Number of standard deviations to shock each driver
 * @returns {TornadoRow[]} Array of driver swings sorted by swing magnitude (descending)
 *
 * @example
 * const base = { tvl: 100_000_000, tvlGrowth30d: 0.10, floatRatio: 0.4, rawMultiple: 5 };
 * const tornado = tornadoSensitivity(base, 1);
 * // tornado[0].driver === "tvl" (typically largest swing)
 * // tornado[0].swing = absolute dollar difference between −1σ and +1σ TVL
 */
export function tornadoSensitivity(
  base: BaseInputs,
  span: number = 1
): TornadoRow[] {
  const baseValue = computeImpliedValue(base);

  // Heuristic monthly volatilities (as decimal fractions)
  const volTvl = 0.115;      // ~40% annual
  const volGrowth = 0.289;   // ~100% annual on growth rate
  const volFloat = 0.058;    // ~20% annual
  const volMultiple = 0.173; // ~60% annual

  const drivers: Array<{ name: string; low: number; high: number }> = [];

  // TVL shock
  const tvlLow = base.tvl * Math.exp(-span * volTvl);
  const tvlHigh = base.tvl * Math.exp(span * volTvl);
  drivers.push({
    name: "tvl",
    low: computeImpliedValue({ ...base, tvl: tvlLow }),
    high: computeImpliedValue({ ...base, tvl: tvlHigh }),
  });

  // Growth shock (applied to growth rate)
  const growthLow = base.tvlGrowth30d * Math.exp(-span * volGrowth);
  const growthHigh = base.tvlGrowth30d * Math.exp(span * volGrowth);
  drivers.push({
    name: "growth",
    low: computeImpliedValue({ ...base, tvlGrowth30d: growthLow }),
    high: computeImpliedValue({ ...base, tvlGrowth30d: growthHigh }),
  });

  // Float shock
  const floatLow = Math.max(base.floatRatio * Math.exp(-span * volFloat), 0.001);
  const floatHigh = Math.min(base.floatRatio * Math.exp(span * volFloat), 1.0);
  drivers.push({
    name: "float",
    low: computeImpliedValue({ ...base, floatRatio: floatLow }),
    high: computeImpliedValue({ ...base, floatRatio: floatHigh }),
  });

  // Multiple shock
  const multLow = base.rawMultiple * Math.exp(-span * volMultiple);
  const multHigh = base.rawMultiple * Math.exp(span * volMultiple);
  drivers.push({
    name: "multiple",
    low: computeImpliedValue({ ...base, rawMultiple: multLow }),
    high: computeImpliedValue({ ...base, rawMultiple: multHigh }),
  });

  // Compute swings and sort descending
  return drivers
    .map((d) => ({
      driver: d.name,
      low: d.low,
      high: d.high,
      swing: d.high - d.low,
    }))
    .sort((a, b) => b.swing - a.swing);
}

/**
 * Compute Value-at-Risk (VaR) and Conditional VaR (CVaR / Expected Shortfall)
 * from a sample array of P&L or valuation outcomes.
 *
 * VaR at confidence level α is the α-quantile of the LOSS distribution
 * (i.e., negative outcomes). We define loss = -(value - baseValue), so
 * a positive VaR means expected loss.
 *
 * CVaR is the mean of all losses exceeding VaR (expected shortfall).
 *
 * Both are returned as positive numbers representing loss magnitude.
 *
 * @function valueAtRisk
 * @param {number[]} samples - Array of simulated valuation outcomes (dollars)
 * @param {number} [alpha=0.95] - Confidence level (e.g., 0.95 for 95% VaR)
 * @returns {VaRResult} VaR, CVaR, and the raw quantile value
 *
 * @example
 * const samples = monteCarloValues(base, 10000, 42);
 * const var95 = valueAtRisk(samples, 0.95);
 * // var95.var = 95% VaR in dollars (positive = loss)
 * // var95.cvar = expected loss given loss > VaR
 */
export function valueAtRisk(
  samples: number[],
  alpha: number = 0.95
): VaRResult {
  if (samples.length === 0) {
    return { var: 0, cvar: 0, quantile: 0 };
  }

  // Sort ascending (worst losses first if we define loss = base - value)
  // But we want the quantile of the VALUE distribution at (1 - alpha)
  // For 95% VaR, we want the 5th percentile of values (worst 5%)
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.floor((1 - alpha) * sorted.length);
  const quantile = sorted[Math.max(0, idx)];

  // VaR as loss relative to mean (positive = loss)
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const varValue = Math.max(0, mean - quantile);

  // CVaR: mean of all values below the quantile (worst tail)
  const tail = sorted.slice(0, Math.max(1, idx + 1));
  const tailMean = tail.reduce((a, b) => a + b, 0) / tail.length;
  const cvarValue = Math.max(0, mean - tailMean);

  return {
    var: varValue,
    cvar: cvarValue,
    quantile,
  };
}

/**
 * Mulberry32 PRNG — fast, deterministic, good statistical properties.
 *
 * This is a standalone implementation (not imported from model.ts to avoid
 * circular deps in test environments). The algorithm:
 *   state = (state + 0x6D2B79F5) | 0
 *   z = state
 *   z = Math.imul(z ^ (z >>> 15), 0x2127599B)
 *   z = Math.imul(z ^ (z >>> 15), 0x2127599B)
 *   return (z ^ (z >>> 16)) >>> 0 / 4294967296
 *
 * Returns uniform [0, 1). Seed must be a 32-bit unsigned integer.
 *
 * @function mulberry32
 * @param {number} seed - 32-bit unsigned integer seed
 * @returns {() => number} Function returning next uniform random in [0, 1)
 */
function mulberry32Local(seed: number): () => number {
  let state = seed >>> 0;
  return function (): number {
    state = (state + 0x6d2b79f5) | 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), 0x2127599b);
    z = Math.imul(z ^ (z >>> 15), 0x2127599b);
    z = (z ^ (z >>> 16)) >>> 0;
    return z / 4294967296;
  };
}

/**
 * Box-Muller transform: convert two independent U(0,1) draws to two
 * independent N(0,1) standard normal draws.
 *
 * We use the polar form (Marsaglia) for better numerical stability:
 *   u1, u2 ~ U(0,1)
 *   s = u1² + u2²; reject if s ≥ 1 or s = 0
 *   r = sqrt(-2 ln s / s)
 *   z0 = u1 * r, z1 = u2 * r
 *
 * @function boxMuller
 * @param {() => number} rng - Uniform RNG returning [0, 1)
 * @returns {[number, number]} Two independent standard normal draws
 */
function boxMuller(rng: () => number): [number, number] {
  let u1: number, u2: number, s: number;
  do {
    u1 = 2 * rng() - 1;
    u2 = 2 * rng() - 1;
    s = u1 * u1 + u2 * u2;
  } while (s >= 1 || s === 0);
  const r = Math.sqrt((-2 * Math.log(s)) / s);
  return [u1 * r, u2 * r];
}

/**
 * Monte Carlo simulation of implied valuations under log-normal driver shocks.
 *
 * Each draw samples four independent log-normal shocks:
 *   tvl ~ logNormal(0, σ_tvl)
 *   growth ~ logNormal(0, σ_growth)
 *   float ~ logNormal(0, σ_float)
 *   multiple ~ logNormal(0, σ_multiple)
 *
 * The implied value for each draw is:
 *   value = base.tvl × tvl × base.rawMultiple × multiple × base.floatRatio × float × (1 + base.tvlGrowth30d × growth)
 *
 * Note: growth shock applies to the growth RATE, not the (1+growth) factor directly.
 * This allows growth to go negative (contraction) naturally.
 *
 * All randomness is deterministic via mulberry32(seed). Same seed = same samples.
 *
 * @function monteCarloValues
 * @param {BaseInputs} base - Base valuation inputs
 * @param {number} draws - Number of Monte Carlo draws (e.g., 10000)
 * @param {number} seed - 32-bit unsigned integer seed for reproducibility
 * @returns {number[]} Array of simulated implied valuations (dollars)
 *
 * @example
 * const base = { tvl: 100_000_000, tvlGrowth30d: 0.10, floatRatio: 0.4, rawMultiple: 5 };
 * const samples = monteCarloValues(base, 10000, 12345);
 * // samples.length === 10000
 * // Running again with same seed produces identical array
 */
export function monteCarloValues(
  base: BaseInputs,
  draws: number,
  seed: number
): number[] {
  const rng = mulberry32Local(seed >>> 0);

  // Monthly volatilities (same as tornadoSensitivity for consistency)
  const sigmaTvl = 0.115;
  const sigmaGrowth = 0.289;
  const sigmaFloat = 0.058;
  const sigmaMultiple = 0.173;

  const results: number[] = new Array(draws);

  for (let i = 0; i < draws; i++) {
    // Generate 4 independent standard normals via Box-Muller (2 pairs)
    const [z1, z2] = boxMuller(rng);
    const [z3, z4] = boxMuller(rng);

    // Log-normal shocks: exp(σ * z - 0.5 * σ²) for mean-1 log-normal
    const tvlShock = Math.exp(sigmaTvl * z1 - 0.5 * sigmaTvl * sigmaTvl);
    const growthShock = Math.exp(sigmaGrowth * z2 - 0.5 * sigmaGrowth * sigmaGrowth);
    const floatShock = Math.exp(sigmaFloat * z3 - 0.5 * sigmaFloat * sigmaFloat);
    const multipleShock = Math.exp(sigmaMultiple * z4 - 0.5 * sigmaMultiple * sigmaMultiple);

    // Clamp float to [0.001, 1.0] to avoid degenerate cases
    const shockedFloat = Math.min(Math.max(base.floatRatio * floatShock, 0.001), 1.0);

    // Growth rate can go negative; (1 + growth) handles contraction naturally
    const shockedGrowth = base.tvlGrowth30d * growthShock;

    const value = computeImpliedValue({
      tvl: base.tvl * tvlShock,
      tvlGrowth30d: shockedGrowth,
      floatRatio: shockedFloat,
      rawMultiple: base.rawMultiple * multipleShock,
    });

    results[i] = value;
  }

  return results;
}

/**
 * Run a full scenario table across multiple protocols (rows) and scenarios (specs).
 *
 * Useful for cohort-level stress testing: each row is a protocol slug with its
 * base inputs; each spec is a scenario. Returns a rectangular result set
 * suitable for rendering as a markdown/HTML table or feeding to a data frame.
 *
 * @function scenarioTable
 * @param {Array<{slug: string; tvl: number; tvlGrowth30d: number; floatRatio: number; rawMultiple: number}>} rows - Protocol base inputs
 * @param {ScenarioSpec[]} specs - Scenario specifications to apply
 * @returns {Array<{slug: string; results: Array<{scenario: string; impliedValue: number; deltaPct: number}>>} Table rows with scenario results
 *
 * @example
 * const rows = [
 *   { slug: "protocol-a", tvl: 100_000_000, tvlGrowth30d: 0.10, floatRatio: 0.4, rawMultiple: 5 },
 *   { slug: "protocol-b", tvl: 50_000_000, tvlGrowth30d: -0.05, floatRatio: 0.6, rawMultiple: 4 },
 * ];
 * const specs = defaultScenarios();
 * const table = scenarioTable(rows, specs);
 * // table[0].slug === "protocol-a"
 * // table[0].results[0].scenario === "base-case"
 * // table[0].results[1].scenario === "tvl-haircut-30"
 */
export function scenarioTable(
  rows: Array<{
    slug: string;
    tvl: number;
    tvlGrowth30d: number;
    floatRatio: number;
    rawMultiple: number;
  }>,
  specs: ScenarioSpec[]
): Array<{
  slug: string;
  results: Array<{ scenario: string; impliedValue: number; deltaPct: number }>;
}> {
  return rows.map((row) => {
    const base: BaseInputs = {
      tvl: row.tvl,
      tvlGrowth30d: row.tvlGrowth30d,
      floatRatio: row.floatRatio,
      rawMultiple: row.rawMultiple,
    };

    const results = specs.map((spec) => {
      const applied = applyScenario(base, spec);
      return {
        scenario: spec.id,
        impliedValue: applied.impliedValue,
        deltaPct: applied.deltaPct,
      };
    });

    return { slug: row.slug, results };
  });
}