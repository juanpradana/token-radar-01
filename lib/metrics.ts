/**
 * lib/metrics.ts
 *
 * Evaluation and calibration metrics for the Token Radar's implied-value forecasts.
 *
 * The radar emits probability-like quantities (token odds, hazard rates, the fraction of
 * a value band realised) and must be judged on two separate axes before capital moves:
 * sharpness (how concentrated and decisive the forecasts are) and calibration (whether a
 * 0.7 forecast really happens about 70% of the time). This module provides the standard
 * proper scoring rules, discrimination metrics and calibration diagnostics used in
 * quantitative finance and machine learning, all as pure deterministic functions.
 *
 * Design constraints that shaped the file:
 * - No third-party packages: the competition environment runs Node's standard library only.
 * - No ambient randomness: all bootstrap resampling is driven by a fixed-seed xorshift32
 *   generator, so any interval printed in a report can be reproduced byte for byte.
 * - No IO and no wall-clock reads: identical inputs always produce identical outputs, which
 *   keeps the dossier auditable and makes snapshot tests stable.
 * - Validation is loud: wrong shapes raise TypeError, out-of-domain probabilities raise
 *   RangeError. Silently coercing bad data into a metric hides the very error the metric
 *   exists to detect.
 */

/** A single bin on the reliability (calibration) curve. */
export interface ReliabilityBin {
  /** Bin index, starting at 0, in ascending forecast order. */
  bin: number;
  /** Mean forecast probability inside this bin. */
  meanPred: number;
  /** Observed fraction of positive outcomes inside this bin. */
  fracPos: number;
  /** Number of observations that landed in this bin. */
  count: number;
}

/**
 * Result of a bootstrap percentile confidence interval.
 *
 * Notes:
 * - `mean` is the average of the resampled statistic draws, not the statistic on the
 *   original sample; it is included because skewed bootstrap distributions (Brier score,
 *   log loss) can pull the mean away from the central percentiles.
 * - `lo` and `hi` are the alpha/2 and 1 - alpha/2 quantiles of the draws.
 */
export interface BootstrapCI {
  /** The mean of the bootstrap distribution of the statistic. */
  mean: number;
  /** Lower percentile bound (alpha / 2). */
  lo: number;
  /** Upper percentile bound (1 - alpha / 2). */
  hi: number;
}

/**
 * One named probability/outcome pair accumulated by {@link MetricsSummary}.
 *
 * Notes:
 * - Predictions and outcomes are stored together, never in separate arrays, because every
 *   metric here is a paired statistic. Resampling them independently would break the
 *   correspondence and produce meaningless intervals.
 */
export interface SummaryObservation {
  /** Label grouping the observation (for example "odds" or "hazard"). */
  name: string;
  /** Forecast probability in [0, 1]. */
  pred: number;
  /** Realised binary outcome, 0 or 1. */
  outcome: number;
}

/**
 * A point estimate alongside its bootstrap interval.
 *
 * Notes:
 * - When fewer than two usable draws exist, the interval collapses to the point estimate
 *   rather than lying with a spuriously narrow band.
 */
export interface MetricInterval {
  /** Statistic computed on the full observation set. */
  value: number;
  /** Mean of the bootstrap draws. */
  mean: number;
  /** Lower percentile bound. */
  lo: number;
  /** Upper percentile bound. */
  hi: number;
}

/**
 * JSON-safe report produced by {@link MetricsSummary.toJSON}.
 *
 * Notes:
 * - Every metric is `null` only when the summary holds no observations at all, which keeps
 *   `JSON.stringify` output valid instead of emitting the non-standard `NaN` token.
 * - `names` carries the raw observation counts per label so a reader can tell a thin subset
 *   from a well-populated one before trusting an interval.
 */
export interface MetricsSnapshot {
  /** Total paired observations accumulated. */
  observations: number;
  /** Observation count per label. */
  names: Record<string, number>;
  /** Brier score with interval, or null when empty. */
  brier: MetricInterval | null;
  /** Log loss with interval, or null when empty. */
  logLoss: MetricInterval | null;
  /** ROC AUC with interval, or null when empty. */
  aucRoc: MetricInterval | null;
  /** PR AUC with interval, or null when empty. */
  aucPr: MetricInterval | null;
  /** Expected calibration error with interval, or null when empty. */
  ece: MetricInterval | null;
}

/** Fixed xorshift32 seed: the 32-bit golden-ratio constant. */
const XORSHAFT_SEED = 0x9e3779b9;

/** Default bootstrap resample count, matching the valuation pipeline's convention. */
const DEFAULT_RESAMPLES = 2000;

/** Default two-sided significance level: a 90% interval. */
const DEFAULT_ALPHA = 0.1;

/** Floor used by log loss to keep probabilities off the poles. */
const DEFAULT_LOG_EPS = 1e-15;

/**
 * Builds a fresh xorshift32 generator seeded from a constant.
 *
 * A module-level mutable generator would make results depend on how many bootstraps had
 * run before, so every call site constructs its own generator from the same fixed seed.
 * That gives common random numbers across metrics in one report while keeping any single
 * computation reproducible in isolation.
 *
 * Notes:
 * - xorshift32 has a full period of 2^32 - 1 whenever the state is non-zero; the chosen
 *   seed is non-zero.
 * - The shift sequence (13, 17, 5) is the original Marsaglia triple, which passes SmallCrush.
 * - The state is normalised to unsigned after every step so JavaScript's signed 32-bit
 *   bitwise operators cannot leak negatives into the output.
 */
function makeXorshift32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    let x = state;
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    state = x >>> 0;
    return state / 4294967296;
  };
}

/** Throws unless value is a finite probability in the closed unit interval. */
function assertProbability(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number, received ${String(value)}`);
  }
  if (value < 0 || value > 1) {
    throw new RangeError(`${label} must lie in [0, 1], received ${value}`);
  }
}

/** Throws unless value is exactly 0 or 1. */
function assertBinary(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number, received ${String(value)}`);
  }
  if (value !== 0 && value !== 1) {
    throw new RangeError(`${label} must be 0 or 1, received ${value}`);
  }
}

/** Validates paired probability/outcome arrays and returns their shared length. */
function assertPaired(preds: readonly number[], outcomes: readonly number[]): number {
  if (!Array.isArray(preds) || !Array.isArray(outcomes)) {
    throw new TypeError("preds and outcomes must be arrays");
  }
  if (preds.length !== outcomes.length) {
    throw new RangeError("preds and outcomes must have the same length");
  }
  for (let i = 0; i < preds.length; i += 1) {
    assertProbability(preds[i]!, `preds[${i}]`);
    assertBinary(outcomes[i]!, `outcomes[${i}]`);
  }
  return preds.length;
}

/** Linear-interpolated quantile of an ascending sorted array. */
function quantileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 1) return sorted[0]!;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  const weight = pos - lo;
  return sorted[lo]! * (1 - weight) + sorted[hi]! * weight;
}

/** Returns the indices 0..n-1 sorted by the given score descending (stable by index). */
function sortDescending(preds: readonly number[]): number[] {
  const order = new Array<number>(preds.length);
  for (let i = 0; i < preds.length; i += 1) order[i] = i;
  order.sort((a, b) => preds[b]! - preds[a]! || a - b);
  return order;
}

/** Returns the indices 0..n-1 sorted by the given score ascending (stable by index). */
function sortAscending(preds: readonly number[]): number[] {
  const order = new Array<number>(preds.length);
  for (let i = 0; i < preds.length; i += 1) order[i] = i;
  order.sort((a, b) => preds[a]! - preds[b]! || a - b);
  return order;
}

/**
 * Computes the Brier score (mean squared error) for probabilistic forecasts.
 *
 * The Brier score is the workhorse proper scoring rule for binary outcomes: it averages the
 * squared difference between forecast probability and realised outcome. A perfect oracle
 * scores 0; a constant 0.5 forecast scores 0.25 on balanced data.
 *
 * @param preds Forecast probabilities in [0, 1].
 * @param outcomes Binary outcomes, each 0 or 1.
 * @returns Mean squared error between forecast and outcome.
 *
 * Notes:
 * - Proper: expected score is minimised by reporting the true probability, so the radar
 *   cannot game it by hedging or exaggerating.
 * - Bounded in [0, 1], which makes it comparable across subsets without rescaling.
 * - Pairs are read positionally; index i of preds is matched with index i of outcomes.
 */
export function brierScore(preds: number[], outcomes: number[]): number {
  const n = assertPaired(preds, outcomes);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const delta = preds[i]! - outcomes[i]!;
    sum += delta * delta;
  }
  return sum / n;
}

/**
 * Computes logarithmic loss (cross-entropy) for probabilistic forecasts.
 *
 * Log loss is the negative mean log likelihood of the outcomes under the forecasts. It is
 * unbounded above, so it punishes confident mistakes far harder than the Brier score does.
 * That severity is the point: an implied-value model that assigns 0.99 to a token that never
 * launches should hurt the score badly enough that the failure is impossible to ignore.
 *
 * @param preds Forecast probabilities in [0, 1].
 * @param outcomes Binary outcomes, each 0 or 1.
 * @param eps Clamp applied to probabilities before taking the log; default 1e-15.
 * @returns Average negative log likelihood.
 *
 * Notes:
 * - Strictly proper, like the Brier score, but far more sensitive to tail confidence.
 * - The clamp keeps 0 and 1 finite; 1e-15 sits below double-precision resolution for
 *   probabilities that a forecast pipeline can realistically produce.
 * - `eps` must be positive and below 0.5; larger values would distort central forecasts.
 */
export function logLoss(preds: number[], outcomes: number[], eps = DEFAULT_LOG_EPS): number {
  const n = assertPaired(preds, outcomes);
  if (!Number.isFinite(eps) || eps <= 0 || eps >= 0.5) {
    throw new RangeError(`eps must be a finite number in (0, 0.5), received ${eps}`);
  }
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const clamped = Math.min(1 - eps, Math.max(eps, preds[i]!));
    sum += outcomes[i] === 1 ? -Math.log(clamped) : -Math.log(1 - clamped);
  }
  return sum / n;
}

/**
 * Computes the area under the ROC curve with trapezoidal integration.
 *
 * The ROC curve sweeps a threshold over the forecasts and traces true positive rate against
 * false positive rate. Its area is the probability that a randomly chosen positive is ranked
 * above a randomly chosen negative, which is exactly the discrimination question the radar
 * asks: does the model put real launches above dead ones?
 *
 * @param preds Forecast scores in [0, 1].
 * @param outcomes Binary outcomes, each 0 or 1.
 * @returns AUC in [0, 1]; 0.5 is chance, 1 is perfect separation.
 *
 * Notes:
 * - Ties in predictions are handled by average rank: all tied scores advance the ROC as one
 *   vertical step, so the trapezoid across the block is exact rather than order-dependent.
 * - Returns 0.5 when only one class is present; discrimination is undefined, and 0.5 is the
 *   no-skill reference a reader expects.
 * - Equal to the Mann-Whitney U statistic divided by the product of class counts.
 */
export function aucRoc(preds: number[], outcomes: number[]): number {
  const n = assertPaired(preds, outcomes);
  if (n === 0) return 0.5;
  let positives = 0;
  for (let i = 0; i < n; i += 1) if (outcomes[i] === 1) positives += 1;
  const negatives = n - positives;
  if (positives === 0 || negatives === 0) return 0.5;

  const order = sortDescending(preds);
  let tp = 0;
  let fp = 0;
  let prevTpr = 0;
  let prevFpr = 0;
  let area = 0;
  let cursor = 0;

  while (cursor < n) {
    const score = preds[order[cursor]!]!;
    let blockTp = 0;
    let blockFp = 0;
    let next = cursor;
    // Consume the whole tie block before moving the ROC point; splitting a tie would make
    // the area depend on arbitrary input ordering.
    while (next < n && preds[order[next]!] === score) {
      if (outcomes[order[next]!] === 1) blockTp += 1;
      else blockFp += 1;
      next += 1;
    }
    tp += blockTp;
    fp += blockFp;
    const tpr = tp / positives;
    const fpr = fp / negatives;
    area += ((fpr - prevFpr) * (tpr + prevTpr)) / 2;
    prevTpr = tpr;
    prevFpr = fpr;
    cursor = next;
  }
  return area;
}

/**
 * Computes the area under the precision-recall curve using step interpolation.
 *
 * Precision-recall is the honest view when the positive class is rare, which is the norm for
 * token launches: ROC AUC can look flattering while precision stays low. Here the PR curve is
 * treated as a right-continuous step function and integrated as sum of (recall gain times
 * precision at that step), the standard average-precision definition.
 *
 * @param preds Forecast scores in [0, 1].
 * @param outcomes Binary outcomes, each 0 or 1.
 * @returns AUPR in [0, 1]; the no-skill baseline equals the positive prevalence.
 *
 * Notes:
 * - Tied scores form one threshold block, matching how a real cutoff would behave.
 * - Returns 0 when there are no positives and 1 when every outcome is positive; in both cases
 *   the curve has no useful discrimination to measure.
 * - Step interpolation, not the max-precision envelope, keeps the score conservative: an
 *   unlucky mid-ranking run of errors still costs area.
 */
export function aucPr(preds: number[], outcomes: number[]): number {
  const n = assertPaired(preds, outcomes);
  if (n === 0) return 0;
  let positives = 0;
  for (let i = 0; i < n; i += 1) if (outcomes[i] === 1) positives += 1;
  if (positives === 0) return 0;
  if (positives === n) return 1;

  const order = sortDescending(preds);
  let tp = 0;
  let fp = 0;
  let prevRecall = 0;
  let area = 0;
  let cursor = 0;

  while (cursor < n) {
    const score = preds[order[cursor]!]!;
    let next = cursor;
    while (next < n && preds[order[next]!] === score) {
      if (outcomes[order[next]!] === 1) tp += 1;
      else fp += 1;
      next += 1;
    }
    const recall = tp / positives;
    if (recall > prevRecall) {
      const precision = tp / (tp + fp);
      area += (recall - prevRecall) * precision;
      prevRecall = recall;
    }
    cursor = next;
  }
  return area;
}

/**
 * Partitions sorted observation indices into equal-mass bins.
 *
 * Equal-mass (equal-count) binning gives every bin comparable statistical power, which
 * matters more than equal-width binning when forecasts pile up near the base rate and leave
 * the tails empty. Boundaries are rounded so that bin sizes differ by at most one.
 *
 * Notes:
 * - The bin count is clamped to the sample size; asking for more bins than points would
 *   otherwise create empty bins with undefined means.
 * - Returns contiguous index ranges from an ascending sort, so bin 0 holds the lowest
 *   forecasts and the last bin the highest.
 */
function equalMassBins(preds: readonly number[], bins: number): number[][] {
  const n = preds.length;
  const order = sortAscending(preds);
  const effective = Math.max(1, Math.min(bins, n));
  const groups: number[][] = [];
  for (let b = 0; b < effective; b += 1) {
    const start = Math.round((b * n) / effective);
    const end = Math.round(((b + 1) * n) / effective);
    groups.push(order.slice(start, end));
  }
  return groups;
}

/** Validates a requested bin count. */
function assertBinCount(bins: number, n: number): number {
  if (!Number.isInteger(bins) || bins < 1) {
    throw new RangeError(`bins must be a positive integer, received ${bins}`);
  }
  return Math.min(bins, Math.max(1, n));
}

/**
 * Computes the expected calibration error (ECE) with equal-mass bins.
 *
 * ECE aggregates the reliability diagram into one number: the sample-weighted average gap
 * between mean forecast and observed frequency across bins. It answers "when the radar says
 * 0.30, does roughly 30% of the cohort deliver?" in a form that can be tracked release to
 * release.
 *
 * @param preds Forecast probabilities in [0, 1].
 * @param outcomes Binary outcomes, each 0 or 1.
 * @param bins Desired number of equal-mass bins; default 10.
 * @returns Sample-weighted mean absolute calibration gap; 0 is perfect.
 *
 * Notes:
 * - Uses equal-mass bins for stable per-bin estimates (see {@link reliabilityCurve}).
 * - Bins never receive zero weight, so empty bins cannot silently deflate the error.
 * - Not a proper scoring rule: it measures calibration only, not resolution, so pair it with
 *   the Brier score or AUC when judging a model.
 */
export function expectedCalibrationError(preds: number[], outcomes: number[], bins = 10): number {
  const n = assertPaired(preds, outcomes);
  if (n === 0) return 0;
  const effective = assertBinCount(bins, n);
  let weightedGap = 0;
  for (const group of equalMassBins(preds, effective)) {
    if (group.length === 0) continue;
    let sumPred = 0;
    let sumOutcome = 0;
    for (const idx of group) {
      sumPred += preds[idx]!;
      sumOutcome += outcomes[idx]!;
    }
    const meanPred = sumPred / group.length;
    const fracPos = sumOutcome / group.length;
    weightedGap += group.length * Math.abs(meanPred - fracPos);
  }
  return weightedGap / n;
}

/**
 * Computes the reliability curve (calibration plot data) with equal-mass bins.
 *
 * Each returned point is one bin of a reliability diagram: mean forecast on the x-axis,
 * observed positive fraction on the y-axis. Perfect calibration puts every point on the
 * diagonal y = x; a curve above the diagonal means the radar under-promises, below means it
 * over-promises.
 *
 * @param preds Forecast probabilities in [0, 1].
 * @param outcomes Binary outcomes, each 0 or 1.
 * @param bins Desired number of equal-mass bins; default 10.
 * @returns Bins ordered by increasing mean forecast.
 *
 * Notes:
 * - Equal-mass binning keeps the curve legible even when forecasts cluster.
 * - The `count` field lets a consumer size the marker or discount a thin tail bin.
 * - Returns an empty array for empty input rather than throwing, since a curve is a display
 *   artifact and an empty curve is a truthful depiction of no data.
 */
export function reliabilityCurve(
  preds: number[],
  outcomes: number[],
  bins = 10
): ReliabilityBin[] {
  const n = assertPaired(preds, outcomes);
  if (n === 0) return [];
  const effective = assertBinCount(bins, n);
  const curve: ReliabilityBin[] = [];
  let index = 0;
  for (const group of equalMassBins(preds, effective)) {
    if (group.length === 0) continue;
    let sumPred = 0;
    let sumOutcome = 0;
    for (const idx of group) {
      sumPred += preds[idx]!;
      sumOutcome += outcomes[idx]!;
    }
    curve.push({
      bin: index,
      meanPred: sumPred / group.length,
      fracPos: sumOutcome / group.length,
      count: group.length,
    });
    index += 1;
  }
  return curve;
}

/**
 * Computes a bootstrap percentile confidence interval for a scalar statistic.
 *
 * Resamples the data with replacement, applies the statistic to each resample, and reports
 * the mean and central percentiles of the resulting distribution. The percentile method is
 * distribution-free, which suits metrics whose sampling distribution is visibly skewed.
 *
 * @param data Numeric observations.
 * @param fn Pure statistic mapping an array to a scalar.
 * @param n Number of resamples; default 2000.
 * @param alpha Two-sided significance level; default 0.1 for a 90% interval.
 * @returns Mean, lower and upper percentile bounds.
 *
 * Notes:
 * - A fresh xorshift32 generator seeded from the fixed constant is created per call, so the
 *   interval depends only on the inputs, never on call history.
 * - Non-finite draws (for example, a resample where a statistic divides by zero) are dropped
 *   before percentiles are computed; if fewer than two survive the point estimate is returned
 *   with a collapsed interval rather than a fabricated band.
 * - The statistic is applied to the resampled array directly; for paired metrics prefer
 *   {@link MetricsSummary}, which resamples pred/outcome pairs together.
 */
export function bootstrapCI(
  data: number[],
  fn: (arr: number[]) => number,
  n = DEFAULT_RESAMPLES,
  alpha = DEFAULT_ALPHA
): BootstrapCI {
  if (!Array.isArray(data)) throw new TypeError("data must be an array");
  if (data.length < 2) throw new RangeError("data must have at least 2 elements");
  if (typeof fn !== "function") throw new TypeError("fn must be a function");
  if (!Number.isInteger(n) || n < 1) throw new RangeError("n must be a positive integer");
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError("alpha must be a finite number in (0, 1)");
  }
  for (let i = 0; i < data.length; i += 1) {
    if (!Number.isFinite(data[i])) {
      throw new TypeError(`data[${i}] must be a finite number`);
    }
  }

  const random = makeXorshift32(XORSHAFT_SEED);
  const size = data.length;
  const draws: number[] = [];
  for (let iter = 0; iter < n; iter += 1) {
    const resample = new Array<number>(size);
    for (let i = 0; i < size; i += 1) {
      resample[i] = data[Math.floor(random() * size)]!;
    }
    const value = fn(resample);
    if (Number.isFinite(value)) draws.push(value);
  }

  if (draws.length < 2) {
    const point = fn(data.slice());
    return { mean: point, lo: point, hi: point };
  }
  draws.sort((a, b) => a - b);
  const mean = draws.reduce((a, b) => a + b, 0) / draws.length;
  return {
    mean,
    lo: quantileSorted(draws, alpha / 2),
    hi: quantileSorted(draws, 1 - alpha / 2),
  };
}

/**
 * Ranks values with mid-rank (average-rank) tie correction.
 *
 * Tied values must share the average of the ranks they would have occupied; assigning them
 * arbitrary distinct ranks would make the correlation depend on input order and could push
 * the coefficient outside [-1, 1].
 *
 * Notes:
 * - Ranks are 1-based.
 * - Runs in O(n log n) via a single sort plus a linear scan over tie blocks.
 */
function midRanks(values: readonly number[]): number[] {
  const n = values.length;
  const indexed = values.map((value, index) => ({ value, index }));
  indexed.sort((a, b) => a.value - b.value || a.index - b.index);
  const ranks = new Array<number>(n);
  let cursor = 0;
  while (cursor < n) {
    let end = cursor;
    while (end < n && indexed[end]!.value === indexed[cursor]!.value) end += 1;
    const average = (cursor + 1 + end) / 2;
    for (let k = cursor; k < end; k += 1) ranks[indexed[k]!.index] = average;
    cursor = end;
  }
  return ranks;
}

/**
 * Computes Spearman's rank correlation with mid-rank tie correction.
 *
 * Spearman's rho is the Pearson correlation of the rank vectors, so it measures monotonic
 * association without assuming linearity or normality. The radar uses it to ask whether its
 * ordering of tokens agrees with the eventual ordering of realised value.
 *
 * @param x First variable.
 * @param y Second variable.
 * @returns Rho in [-1, 1]; 0 means no monotonic association.
 *
 * Notes:
 * - Mid-rank correction is mandatory with ties; the shortcut 1 - 6*sum(d^2)/(n(n^2-1)) is
 *   only valid tie-free and is deliberately not used.
 * - Returns 0 when either variable is constant, because the correlation is undefined there
 *   and 0 expresses "no information" without throwing on legitimate flat data.
 * - Both inputs must be finite and equal length; at least two observations are required.
 */
export function spearmanRho(x: number[], y: number[]): number {
  if (!Array.isArray(x) || !Array.isArray(y)) {
    throw new TypeError("x and y must be arrays");
  }
  if (x.length !== y.length) {
    throw new RangeError("x and y must have the same length");
  }
  const n = x.length;
  if (n < 2) throw new RangeError("spearmanRho requires at least 2 observations");
  for (let i = 0; i < n; i += 1) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) {
      throw new TypeError(`x[${i}] and y[${i}] must be finite numbers`);
    }
  }

  const rx = midRanks(x);
  const ry = midRanks(y);
  let sumRx = 0;
  let sumRy = 0;
  let sumRx2 = 0;
  let sumRy2 = 0;
  let sumRxRy = 0;
  for (let i = 0; i < n; i += 1) {
    sumRx += rx[i]!;
    sumRy += ry[i]!;
    sumRx2 += rx[i]! * rx[i]!;
    sumRy2 += ry[i]! * ry[i]!;
    sumRxRy += rx[i]! * ry[i]!;
  }
  const denom = Math.sqrt((n * sumRx2 - sumRx * sumRx) * (n * sumRy2 - sumRy * sumRy));
  if (denom === 0) return 0;
  return (n * sumRxRy - sumRx * sumRy) / denom;
}

/**
 * Computes Kendall's tau-b rank correlation by pairwise comparison.
 *
 * Kendall's tau counts concordant minus discordant pairs and normalises by the number of
 * pairs that could disagree. Compared with Spearman, it is less sensitive to the magnitude of
 * rank gaps, which suits ordinal token quality tiers where "a little better" and "much
 * better" should not be weighted differently.
 *
 * @param x First variable.
 * @param y Second variable.
 * @returns Tau-b in [-1, 1].
 *
 * Notes:
 * - O(n^2), which is acceptable for cohort sizes in the hundreds and keeps the code obvious.
 * - Tau-b is used rather than tau-a: pairs tied in either variable are removed from the
 *   denominator, so heavy ties do not silently shrink the coefficient toward zero.
 * - A pair tied in both variables contributes to neither the denominator nor the numerator.
 * - Returns 0 when the denominator vanishes (all pairs tied in one variable).
 */
export function kendallTau(x: number[], y: number[]): number {
  if (!Array.isArray(x) || !Array.isArray(y)) {
    throw new TypeError("x and y must be arrays");
  }
  if (x.length !== y.length) {
    throw new RangeError("x and y must have the same length");
  }
  const n = x.length;
  if (n < 2) throw new RangeError("kendallTau requires at least 2 observations");
  for (let i = 0; i < n; i += 1) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) {
      throw new TypeError(`x[${i}] and y[${i}] must be finite numbers`);
    }
  }

  let concordant = 0;
  let discordant = 0;
  let tiedX = 0;
  let tiedY = 0;
  let tiedBoth = 0;
  for (let i = 0; i < n - 1; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const dx = x[i]! - x[j]!;
      const dy = y[i]! - y[j]!;
      if (dx === 0 && dy === 0) tiedBoth += 1;
      else if (dx === 0) tiedX += 1;
      else if (dy === 0) tiedY += 1;
      else if (dx * dy > 0) concordant += 1;
      else discordant += 1;
    }
  }

  // Tau-b denominator: pairs tied in x (including both-tied) and pairs tied in y
  // (including both-tied) are excluded, each from its own factor.
  const untiedX = concordant + discordant + tiedY;
  const untiedY = concordant + discordant + tiedX;
  const denom = Math.sqrt(untiedX * untiedY);
  if (denom === 0) return 0;
  return (concordant - discordant) / denom;
}

/**
 * Accumulates named probability/outcome observations and reports paired metrics.
 *
 * The summary exists because the radar's diagnostics are all paired statistics over the same
 * set of forecasts: reporting a Brier score for a different subset than the AUC would be
 * misleading. Storing each pair under one name lets a caller partition by model stage (odds,
 * hazard, cohort) while keeping the pairing intact.
 *
 * Notes:
 * - All bootstrap intervals resample pred/outcome pairs jointly; resampling either side alone
 *   would destroy the correspondence the metrics depend on.
 * - Each interval is computed with a fresh fixed-seed generator, so a report is reproducible
 *   and identical regardless of insertion order of whole pairs by name subsets.
 * - The class is mutable by design (it accumulates), but metric methods never mutate stored
 *   observations.
 */
export class MetricsSummary {
  private readonly observations: SummaryObservation[] = [];

  /**
   * Records one named forecast/outcome pair.
   *
   * @param name Label used to group observations.
   * @param pred Forecast probability in [0, 1].
   * @param outcome Realised binary outcome, 0 or 1.
   * @returns This summary, so calls can be chained.
   *
   * Notes:
   * - The empty name is rejected: an unlabelled bucket defeats the purpose of naming.
   * - Validation happens at insertion, so a bad pair fails at the call site rather than
   *   surfacing later inside a metric with a misleading index.
   */
  add(name: string, pred: number, outcome: number): this {
    if (typeof name !== "string" || name.length === 0) {
      throw new TypeError("name must be a non-empty string");
    }
    assertProbability(pred, `pred for "${name}"`);
    assertBinary(outcome, `outcome for "${name}"`);
    this.observations.push({ name, pred, outcome });
    return this;
  }

  /** Number of accumulated pairs, optionally restricted to one label. */
  count(name?: string): number {
    if (name === undefined) return this.observations.length;
    return this.select(name).length;
  }

  /** Distinct observation labels in first-seen order. */
  names(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const observation of this.observations) {
      if (!seen.has(observation.name)) {
        seen.add(observation.name);
        out.push(observation.name);
      }
    }
    return out;
  }

  /** Returns the pairs for a label, or all pairs when no label is given. */
  private select(name?: string): SummaryObservation[] {
    if (name === undefined) return this.observations.slice();
    return this.observations.filter((observation) => observation.name === name);
  }

  /** Extracts validated paired arrays for a label (or all observations). */
  private paired(name?: string): { preds: number[]; outcomes: number[] } {
    const rows = this.select(name);
    if (rows.length === 0) {
      throw new RangeError(`no observations recorded${name === undefined ? "" : ` for "${name}"`}`);
    }
    return {
      preds: rows.map((row) => row.pred),
      outcomes: rows.map((row) => row.outcome),
    };
  }

  /** Brier score over a label (or all observations). */
  brier(name?: string): number {
    const { preds, outcomes } = this.paired(name);
    return brierScore(preds, outcomes);
  }

  /** Log loss over a label (or all observations). */
  logLoss(name?: string, eps = DEFAULT_LOG_EPS): number {
    const { preds, outcomes } = this.paired(name);
    return logLoss(preds, outcomes, eps);
  }

  /** ROC AUC over a label (or all observations). */
  aucRoc(name?: string): number {
    const { preds, outcomes } = this.paired(name);
    return aucRoc(preds, outcomes);
  }

  /** PR AUC over a label (or all observations). */
  aucPr(name?: string): number {
    const { preds, outcomes } = this.paired(name);
    return aucPr(preds, outcomes);
  }

  /** Expected calibration error over a label (or all observations). */
  ece(name?: string, bins = 10): number {
    const { preds, outcomes } = this.paired(name);
    return expectedCalibrationError(preds, outcomes, bins);
  }

  /** Reliability curve over a label (or all observations). */
  reliability(name?: string, bins = 10): ReliabilityBin[] {
    const { preds, outcomes } = this.paired(name);
    return reliabilityCurve(preds, outcomes, bins);
  }

  /**
   * Bootstraps a paired statistic, resampling whole pairs.
   *
   * @param stat Statistic over aligned pred/outcome arrays.
   * @param rows Observation subset to resample.
   * @param resamples Number of draws.
   * @param alpha Two-sided significance level.
   * @returns Point estimate and interval.
   *
   * Notes:
   * - The point estimate is computed once on the original subset; draws estimate its
   *   sampling distribution.
   * - Tied resamples are allowed, as the bootstrap requires; duplicates are intentional.
   */
  private bootstrapPaired(
    stat: (preds: number[], outcomes: number[]) => number,
    rows: SummaryObservation[],
    resamples: number,
    alpha: number
  ): MetricInterval {
    const preds = rows.map((row) => row.pred);
    const outcomes = rows.map((row) => row.outcome);
    const value = stat(preds, outcomes);
    if (rows.length < 2) {
      return { value, mean: value, lo: value, hi: value };
    }

    const random = makeXorshift32(XORSHAFT_SEED);
    const draws: number[] = [];
    for (let iter = 0; iter < resamples; iter += 1) {
      const resampledPreds = new Array<number>(rows.length);
      const resampledOutcomes = new Array<number>(rows.length);
      for (let i = 0; i < rows.length; i += 1) {
        const pick = Math.floor(random() * rows.length);
        resampledPreds[i] = preds[pick]!;
        resampledOutcomes[i] = outcomes[pick]!;
      }
      const draw = stat(resampledPreds, resampledOutcomes);
      if (Number.isFinite(draw)) draws.push(draw);
    }
    if (draws.length < 2) {
      return { value, mean: value, lo: value, hi: value };
    }
    draws.sort((a, b) => a - b);
    return {
      value,
      mean: draws.reduce((a, b) => a + b, 0) / draws.length,
      lo: quantileSorted(draws, alpha / 2),
      hi: quantileSorted(draws, 1 - alpha / 2),
    };
  }

  /**
   * Produces point estimates and bootstrap intervals for every headline metric.
   *
   * @param resamples Resample count per metric; default 2000.
   * @param alpha Two-sided significance level; default 0.1.
   * @param name Optional label to restrict the report to.
   * @returns JSON-safe snapshot with values, intervals and per-label counts.
   *
   * Notes:
   * - When the summary is empty the metric fields are null, keeping JSON output valid.
   * - With a single observation the intervals collapse to the point estimate; that is a
   *   truthful statement about the information available, not an error.
   * - Common random numbers are used across metrics because each starts from the same seed.
   */
  snapshot(
    resamples = DEFAULT_RESAMPLES,
    alpha = DEFAULT_ALPHA,
    name?: string
  ): MetricsSnapshot {
    if (!Number.isInteger(resamples) || resamples < 1) {
      throw new RangeError("resamples must be a positive integer");
    }
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
      throw new RangeError("alpha must be a finite number in (0, 1)");
    }
    const nameCounts: Record<string, number> = {};
    for (const observation of this.observations) {
      nameCounts[observation.name] = (nameCounts[observation.name] ?? 0) + 1;
    }
    const rows = this.select(name);
    if (rows.length === 0) {
      return {
        observations: 0,
        names: nameCounts,
        brier: null,
        logLoss: null,
        aucRoc: null,
        aucPr: null,
        ece: null,
      };
    }
    const eceStat = (preds: number[], outcomes: number[]): number =>
      expectedCalibrationError(preds, outcomes, 10);
    return {
      observations: rows.length,
      names: nameCounts,
      brier: this.bootstrapPaired(brierScore, rows, resamples, alpha),
      logLoss: this.bootstrapPaired(
        (preds, outcomes) => logLoss(preds, outcomes),
        rows,
        resamples,
        alpha
      ),
      aucRoc: this.bootstrapPaired(aucRoc, rows, resamples, alpha),
      aucPr: this.bootstrapPaired(aucPr, rows, resamples, alpha),
      ece: this.bootstrapPaired(eceStat, rows, resamples, alpha),
    };
  }

  /**
   * Serialises the summary for dossier and dashboard output.
   *
   * @returns A JSON-safe snapshot using the default resample count and alpha.
   *
   * Notes:
   * - Takes no parameters so it is safe to hand directly to `JSON.stringify`, which calls
   *   `toJSON` with an internal key argument.
   * - Delegates to {@link MetricsSummary.snapshot}; use that method directly when a custom
   *   resample count is needed.
   */
  toJSON(): MetricsSnapshot {
    return this.snapshot();
  }
}