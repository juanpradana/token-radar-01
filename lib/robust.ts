/**
 * lib/robust.ts
 *
 * Robust location and scale primitives, used to keep the valuation fit from
 * being dragged around by the handful of protocols with absurd TVL or market
 * cap.
 *
 * Why OLS is fragile here: OLS minimises the sum of *squared* residuals, so a
 * point's influence on the fitted slope grows with the square of its distance
 * from the fit. A protocol whose TVL is reported a thousand times too high does
 * not contribute a small wrong answer -- it dominates the normal equations and
 * rotates the slope to accommodate itself. With a few hundred rows, two or
 * three bad protocols can flip the sign of a coefficient, and OLS has a
 * breakdown point of zero: one point, moved far enough, moves the fit
 * arbitrarily far.
 *
 * Why MAD and not the standard deviation: the SD is itself a sum of squares,
 * so it inherits the same flaw. Token market caps and TVLs span many orders of
 * magnitude with a long right tail, and one member of that tail inflates the
 * SD by orders of magnitude. A Z-score against the mean and SD is then blind to
 * the very rows it should flag, because the outlier inflates the denominator
 * that would have exposed it. The median absolute deviation depends only on a
 * median, so up to half the sample can be corrupt before it moves at all, and
 * its influence function is bounded. Scaling by 1.4826 keeps it comparable to a
 * standard deviation on clean Gaussian data, so thresholds stay readable.
 *
 * Every function is pure: inputs are never mutated and no module state is
 * shared. Bad input throws (TypeError for wrong shapes, RangeError for
 * out-of-domain numbers) instead of letting NaN through into the fit.
 */

/** 1 / Phi^-1(0.75): makes the MAD match the SD on normal data. */
const MAD_SCALE = 1.4826;

/** Residual multiple (in MADs) at which huberScale clips an observation. */
const HUBER_GATE = 2.5;

/** Reads an index or throws, so the module also compiles with noUncheckedIndexedAccess. */
function at(values: readonly number[], index: number): number {
  const value = values[index];
  if (value === undefined) {
    throw new RangeError(`index ${index} out of range for a sample of size ${values.length}`);
  }
  return value;
}

/** Throws unless `values` is a non-empty array of finite numbers. */
function assertSample(values: readonly number[], label: string): void {
  if (!Array.isArray(values) || values.length === 0) {
    throw new RangeError(`${label} must be a non-empty array of finite numbers`);
  }
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`${label}[${index}] must be a finite number, received ${String(value)}`);
    }
  }
}

/** Throws unless `q` is a finite number in the closed unit interval. */
function assertUnit(q: number, label: string): void {
  if (typeof q !== 'number' || !Number.isFinite(q) || q < 0 || q > 1) {
    throw new RangeError(`${label} must be a finite number in [0, 1], received ${String(q)}`);
  }
}

/** Throws unless the pair is a valid, non-inverted quantile fence. */
function assertFence(lowerQ: number, upperQ: number): void {
  assertUnit(lowerQ, 'lowerQ');
  assertUnit(upperQ, 'upperQ');
  if (lowerQ > upperQ) {
    throw new RangeError(`lowerQ (${lowerQ}) must not exceed upperQ (${upperQ})`);
  }
}

/** Ascending copy, so callers' arrays are never reordered in place. */
function sortedCopy(values: readonly number[]): number[] {
  return values.slice().sort((left, right) => left - right);
}

function meanOf(values: readonly number[]): number {
  let total = 0;
  for (let index = 0; index < values.length; index += 1) {
    total += at(values, index);
  }
  return total / values.length;
}

/** Median of a sample; averages the two central order statistics when even. */
export function medianOf(values: number[]): number {
  assertSample(values, 'values');
  const sorted = sortedCopy(values);
  const upper = sorted.length >> 1;
  if (sorted.length % 2 === 1) {
    return at(sorted, upper);
  }
  return (at(sorted, upper - 1) + at(sorted, upper)) / 2;
}

/**
 * Quantile of an already-sorted sample, linearly interpolating between order
 * statistics (the type-7 rule R and NumPy default to). q=0 is the minimum,
 * q=0.5 the median, q=1 the maximum.
 */
export function quantileSorted(sorted: number[], q: number): number {
  assertSample(sorted, 'sorted');
  assertUnit(q, 'q');
  for (let index = 1; index < sorted.length; index += 1) {
    if (at(sorted, index) < at(sorted, index - 1)) {
      throw new RangeError(`sorted must be non-decreasing; order broken at index ${index}`);
    }
  }
  if (sorted.length === 1) {
    return at(sorted, 0);
  }
  const position = q * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) {
    return at(sorted, lower);
  }
  const weight = position - lower;
  return at(sorted, lower) * (1 - weight) + at(sorted, upper) * weight;
}

/**
 * Median absolute deviation about the median, scaled by 1.4826 so it reads as
 * a standard deviation on well-behaved data. Preferred scale throughout: 50%
 * breakdown point, bounded influence.
 */
export function mad(values: number[]): number {
  const centre = medianOf(values);
  return MAD_SCALE * medianOf(values.map((value) => Math.abs(value - centre)));
}

/**
 * Clamp values into the [lowerQ, upperQ] quantile fence rather than dropping
 * them. Winsorising keeps every row (and so the fit's degrees of freedom) while
 * capping how far one row can pull the slope. The returned counts say how much
 * of the panel was touched.
 */
export function winsorise(
  values: number[],
  lowerQ: number,
  upperQ: number
): { values: number[]; clippedLow: number; clippedHigh: number; changed: number } {
  assertSample(values, 'values');
  assertFence(lowerQ, upperQ);
  const sorted = sortedCopy(values);
  const clippedLow = quantileSorted(sorted, lowerQ);
  const clippedHigh = quantileSorted(sorted, upperQ);
  let changed = 0;
  const clamped = values.map((value) => {
    if (value < clippedLow) {
      changed += 1;
      return clippedLow;
    }
    if (value > clippedHigh) {
      changed += 1;
      return clippedHigh;
    }
    return value;
  });
  return { values: clamped, clippedLow, clippedHigh, changed };
}

/**
 * Robust scale about `location`: the root-mean-square of the absolute
 * residuals after clipping each one at HUBER_GATE times the MAD-based spread.
 *
 * Clipping, not down-weighting, is what bounds it: no residual can contribute
 * more than (HUBER_GATE * spread)^2 to the mean square, so arbitrary
 * contamination of one row cannot blow the estimate up the way a plain RMS can.
 * On clean Gaussian data it lands just under the SD (only ~1% of a normal
 * sample lies beyond 2.5 SDs), which is the right side to err on for a gate.
 *
 * Returns 0 when over half the sample sits exactly on `location` -- there is no
 * spread to estimate.
 */
export function huberScale(values: number[], location: number): number {
  assertSample(values, 'values');
  if (typeof location !== 'number' || !Number.isFinite(location)) {
    throw new RangeError(`location must be a finite number, received ${String(location)}`);
  }
  const residuals = values.map((value) => Math.abs(value - location));
  let base = MAD_SCALE * medianOf(residuals);
  if (!(base > 0)) {
    base = meanOf(residuals);
  }
  if (!(base > 0)) {
    return 0;
  }
  const cutoff = HUBER_GATE * base;
  let squares = 0;
  for (let index = 0; index < residuals.length; index += 1) {
    const clipped = Math.min(at(residuals, index), cutoff);
    squares += clipped * clipped;
  }
  return Math.sqrt(squares / residuals.length);
}

/**
 * Huber M-estimate of location: iteratively reweighted mean starting from the
 * median (a high-breakdown start), with weights min(1, tuning * scale / |r|).
 * The robust stand-in for the mean, and the right centring constant for the
 * fit; `tuning` near 1.345 gives ~95% efficiency under normality, larger values
 * approach the mean and smaller ones approach the median.
 *
 * The scale is estimated once, from the starting median, and then held fixed.
 * Re-estimating it each sweep is a trap: contaminated data inflates the scale,
 * the larger scale raises the outlier's weight, and the location walks off
 * toward the outlier instead of away from it. A fixed scale makes the
 * objective convex, so IRLS converges and each row's influence is bounded by
 * tuning * scale. `iterations` of 0 returns the median unchanged.
 */
export function huberLocation(values: number[], iterations: number, tuning: number): number {
  assertSample(values, 'values');
  if (!Number.isInteger(iterations) || iterations < 0) {
    throw new RangeError(`iterations must be a non-negative integer, received ${String(iterations)}`);
  }
  if (typeof tuning !== 'number' || !Number.isFinite(tuning) || tuning <= 0) {
    throw new RangeError(`tuning must be a finite number greater than 0, received ${String(tuning)}`);
  }
  let location = medianOf(values);
  const scale = huberScale(values, location);
  if (!(scale > 0)) {
    return location;
  }
  const cutoff = tuning * scale;
  for (let step = 0; step < iterations; step += 1) {
    let weightSum = 0;
    let weightedSum = 0;
    for (let index = 0; index < values.length; index += 1) {
      const value = at(values, index);
      const magnitude = Math.abs(value - location);
      const weight = magnitude <= cutoff ? 1 : cutoff / magnitude;
      weightSum += weight;
      weightedSum += weight * value;
    }
    const next = weightedSum / weightSum;
    const settled = Math.abs(next - location) <= 1e-12 * Math.max(1, Math.abs(location));
    location = next;
    if (settled) {
      break;
    }
  }
  return location;
}

/**
 * Robust Z-scores, (x - median) / (1.4826 * MAD). Using the median and MAD
 * means the outliers cannot inflate the denominator, so an extreme value stays
 * extreme in the output instead of hiding behind a blown-up scale.
 *
 * Degenerate spreads fall back in order: zero MAD (over half the panel equal)
 * to the mean absolute deviation, then to 1 when every value is identical, so
 * the result is a finite zero rather than NaN.
 */
export function robustZScores(values: number[]): number[] {
  assertSample(values, 'values');
  const centre = medianOf(values);
  let scale = mad(values);
  if (!(scale > 0)) {
    scale = meanOf(values.map((value) => Math.abs(value - centre)));
  }
  if (!(scale > 0)) {
    scale = 1;
  }
  return values.map((value) => (value - centre) / scale);
}

/**
 * Rows whose robust Z-score exceeds `threshold` in absolute value, in index
 * order. Both tails are reported -- a collapsed TVL is as much a data problem
 * as an exploded one -- and `z` keeps its sign so the caller can tell them
 * apart.
 */
export function flagOutliers(
  values: number[],
  threshold: number
): { index: number; value: number; z: number }[] {
  assertSample(values, 'values');
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0) {
    throw new RangeError(`threshold must be a finite number greater than 0, received ${String(threshold)}`);
  }
  const scores = robustZScores(values);
  const flagged: { index: number; value: number; z: number }[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const z = at(scores, index);
    if (Math.abs(z) > threshold) {
      flagged.push({ index, value: at(values, index), z });
    }
  }
  return flagged;
}

/**
 * Keep the rows whose value lies inside the [lowerQ, upperQ] quantile fence.
 * The hard-trim counterpart to `winsorise`: use it when the extreme rows are
 * known to be bad data (a mispriced protocol), and prefer winsorising when they
 * are real and only need their leverage capped. The fence is inclusive, rows
 * are compared by value only and never copied, and an empty input gives an
 * empty output.
 */
export function trimExtremes<T>(
  rows: T[],
  valueOf: (row: T) => number,
  lowerQ: number,
  upperQ: number
): T[] {
  if (!Array.isArray(rows)) {
    throw new TypeError('rows must be an array');
  }
  if (typeof valueOf !== 'function') {
    throw new TypeError('valueOf must be a function');
  }
  assertFence(lowerQ, upperQ);
  if (rows.length === 0) {
    return [];
  }
  const values = rows.map((row, index) => {
    const value = valueOf(row);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`valueOf(rows[${index}]) must be a finite number, received ${String(value)}`);
    }
    return value;
  });
  const sorted = sortedCopy(values);
  const lower = quantileSorted(sorted, lowerQ);
  const upper = quantileSorted(sorted, upperQ);
  return rows.filter((_row, index) => {
    const value = values[index];
    return value !== undefined && value >= lower && value <= upper;
  });
}
