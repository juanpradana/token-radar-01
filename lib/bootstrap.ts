/**
 * Bootstrap confidence intervals for the Token Radar valuation model: an OLS
 * fit of log implied value on log TVL, log market cap, age and cohort dummies.
 * OLS standard errors assume normal, homoskedastic errors, which launch data
 * violates; resampling gives distribution-free intervals. All randomness is
 * seeded, so any published interval is exactly reproducible.
 */

/** A confidence interval with the bootstrap median as point estimate. */
export interface Interval {
  low: number; // lower percentile bound
  high: number; // upper percentile bound
  median: number; // median of the draws, a bias-robust point estimate
}

/** Configuration for a bootstrap run. */
export interface BootstrapOptions {
  iterations: number; // number of resamples
  seed: number; // PRNG seed; fixes the draws so a result can be reproduced
  confidence: number; // level in (0, 1); 0.9 gives a 90% interval
  blockSize?: number; // moving-block length; omit for i.i.d. row resampling
}

/** Pipeline default: 2000 draws, 90% confidence, fixed seed. */
export const DEFAULT_BOOTSTRAP: BootstrapOptions = {
  iterations: 2000,
  seed: 20261130,
  confidence: 0.9,
};

/** OLS fit: design matrix (n x p) and targets (n) -> coefficient vector (p). */
export type FitFn = (design: number[][], targets: number[]) => number[];

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}
function assertConfidence(value: number): void {
  if (!Number.isFinite(value) || value <= 0 || value >= 1) {
    throw new RangeError('confidence must be a finite number in (0, 1)');
  }
}
function safeFit(fit: FitFn, design: number[][], targets: number[]): number[] | null {
  try {
    return fit(design, targets);
  } catch {
    return null;
  }
}

/**
 * Creates a seeded Mulberry32 PRNG returning uniform values in [0, 1).
 * Math.random() cannot be seeded, so a published interval could never be
 * reproduced or audited. Mulberry32 is a small, fast 32-bit generator with good
 * equidistribution for Monte Carlo work.
 */
export function makeRandom(seed: number): () => number {
  if (!Number.isFinite(seed)) {
    throw new TypeError('seed must be a finite number');
  }
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Draws n i.i.d. bootstrap row indices, sampling with replacement.
 * Valid when rows are independent: each observation carries equal weight.
 */
export function resampleIndex(n: number, random: () => number): number[] {
  assertPositiveInt(n, 'n');
  if (typeof random !== 'function') throw new TypeError('random must be a function');
  const idx = new Array<number>(n);
  for (let i = 0; i < n; i++) idx[i] = Math.floor(random() * n);
  return idx;
}

/**
 * Draws n row indices as contiguous blocks (moving-block bootstrap).
 * Launches in the same window share market regime shocks; contiguous blocks
 * preserve that dependence and widen intervals instead of pretending it away.
 */
export function blockResampleIndex(n: number, blockSize: number, random: () => number): number[] {
  assertPositiveInt(n, 'n');
  assertPositiveInt(blockSize, 'blockSize');
  if (blockSize > n) throw new RangeError('blockSize must not exceed n');
  if (typeof random !== 'function') throw new TypeError('random must be a function');
  const idx = new Array<number>(n);
  let pos = 0;
  while (pos < n) {
    const start = Math.floor(random() * (n - blockSize + 1));
    const take = Math.min(blockSize, n - pos);
    for (let k = 0; k < take; k++) idx[pos++] = start + k;
  }
  return idx;
}

/**
 * Linear-interpolated q-th quantile of an already sorted array.
 * Interpolation keeps the estimate continuous in q rather than snapping to an
 * order statistic. A single value is returned as-is: every quantile of one point is it.
 */
export function percentile(sorted: number[], q: number): number {
  if (!Array.isArray(sorted)) throw new TypeError('sorted must be an array');
  if (sorted.length === 0) throw new RangeError('sorted must not be empty');
  if (!Number.isFinite(q) || q < 0 || q > 1) throw new RangeError('q must be a finite number in [0, 1]');
  if (sorted.length === 1) return sorted[0];
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const weight = pos - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

/**
 * Builds a percentile confidence interval from bootstrap replicates.
 * The alpha/2 and 1 - alpha/2 quantiles bracket the central mass, so no
 * normality assumption is needed. The median ships alongside because bootstrap
 * distributions of skewed valuation estimates sit off-centre.
 */
export function intervalOf(values: number[], confidence: number): Interval {
  if (!Array.isArray(values)) throw new TypeError('values must be an array');
  if (values.length < 2) throw new RangeError('values must have at least 2 elements');
  assertConfidence(confidence);
  const sorted = [...values].sort((a, b) => a - b);
  const alpha = (1 - confidence) / 2;
  return { low: percentile(sorted, alpha), high: percentile(sorted, 1 - alpha), median: percentile(sorted, 0.5) };
}

/**
 * Bootstraps OLS coefficients by resampling rows and refitting.
 * Approximates the sampling distribution of the estimator without assuming
 * normal or homoskedastic errors. A resample may be rank-deficient or diverge,
 * so any draw whose coefficient vector is missing, mis-sized or non-finite is
 * discarded and counted in `failures`. `predictionInterval` applies surviving
 * draws to the sample centroid, giving a default interval for average
 * covariates; it is null only if no usable draws remain.
 */
export function bootstrapCoefficients(
  design: number[][],
  targets: number[],
  fit: FitFn,
  options: BootstrapOptions
): {
  seed: number;
  iterations: number;
  confidence: number;
  coefficientIntervals: Interval[];
  predictionInterval: Interval | null;
  failures: number;
} {
  if (!Array.isArray(design) || !design.every(Array.isArray)) {
    throw new TypeError('design must be a 2D array');
  }
  if (!Array.isArray(targets)) throw new TypeError('targets must be an array');
  if (typeof fit !== 'function') throw new TypeError('fit must be a function');
  if (options === null || typeof options !== 'object') {
    throw new TypeError('options must be an object');
  }
  const n = design.length;
  assertPositiveInt(n, 'design row count');
  if (targets.length !== n) throw new RangeError('targets length must match design row count');
  const p = design[0].length;
  assertPositiveInt(p, 'design column count');
  if (!design.every((row) => row.length === p && row.every(Number.isFinite))) {
    throw new RangeError('every design row must hold p finite numbers');
  }
  if (!targets.every(Number.isFinite)) throw new RangeError('targets must contain only finite numbers');

  const { iterations, seed, confidence, blockSize } = options;
  assertPositiveInt(iterations, 'iterations');
  if (!Number.isFinite(seed)) throw new RangeError('seed must be a finite number');
  assertConfidence(confidence);
  if (blockSize !== undefined) {
    assertPositiveInt(blockSize, 'blockSize');
    if (blockSize > n) throw new RangeError('blockSize must not exceed design row count');
  }

  const random = makeRandom(seed);
  const drawRows = (): number[] =>
    blockSize === undefined ? resampleIndex(n, random) : blockResampleIndex(n, blockSize, random);

  const draws: number[][] = [];
  let failures = 0;
  for (let iter = 0; iter < iterations; iter++) {
    const idx = drawRows();
    const beta = safeFit(fit, idx.map((r) => design[r]), idx.map((r) => targets[r]));
    if (beta === null || beta.length !== p || !beta.every(Number.isFinite)) {
      failures++;
      continue;
    }
    draws.push(beta);
  }
  if (draws.length < 2) {
    throw new RangeError('fewer than 2 usable bootstrap fits; no intervals possible');
  }

  const coefficientIntervals: Interval[] = [];
  for (let j = 0; j < p; j++) {
    coefficientIntervals.push(intervalOf(draws.map((beta) => beta[j]), confidence));
  }
  const centroid = design[0].map((_, j) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += design[i][j];
    return sum / n;
  });
  let predictionInterval: Interval | null = null;
  try {
    predictionInterval = predictWithDraws(draws, centroid, confidence);
  } catch {
    predictionInterval = null;
  }

  return { seed, iterations, confidence, coefficientIntervals, predictionInterval, failures };
}

/**
 * Applies every coefficient draw to one covariate row.
 * The spread of beta . x across draws is the bootstrap distribution of the
 * fitted log value for that token profile, so its percentiles bound the model's
 * estimate there. This carries estimation uncertainty only; a new noisy
 * observation needs a wider predictive interval on top.
 */
export function predictWithDraws(draws: number[][], row: number[], confidence: number): Interval {
  if (!Array.isArray(draws) || !draws.every(Array.isArray)) {
    throw new TypeError('draws must be a 2D array');
  }
  if (!Array.isArray(row) || row.length === 0) throw new TypeError('row must be a non-empty array');
  if (!row.every(Number.isFinite)) throw new RangeError('row must contain only finite numbers');
  assertConfidence(confidence);
  const predicted: number[] = [];
  for (const beta of draws) {
    if (beta.length !== row.length) throw new RangeError('every draw must have the same length as row');
    let sum = 0;
    for (let j = 0; j < row.length; j++) sum += beta[j] * row[j];
    if (Number.isFinite(sum)) predicted.push(sum);
  }
  if (predicted.length < 2) throw new RangeError('need at least 2 finite coefficient draws');
  return intervalOf(predicted, confidence);
}
