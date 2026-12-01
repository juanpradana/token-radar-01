/**
 * Statistical validation toolkit for Token Radar.
 *
 * The scoring layer produces a point estimate of expected return; a point
 * estimate alone is not evidence. This module provides the machinery needed
 * to interrogate that estimate: dispersion measures, downside-aware ratios,
 * drawdown accounting, calibration diagnostics for probability forecasts,
 * and resampling procedures that attach uncertainty bands to every headline
 * number the board displays.
 *
 * Every routine is deliberately pure: inputs are plain arrays of numbers and
 * outputs are plain objects, so the same code path can be exercised from the
 * CLI, from the weekly report generator, and from ad-hoc notebooks without
 * any global state leaking between them.
 */

export interface Dispersion {
  n: number;
  mean: number;
  variance: number;
  stdev: number;
  stderr: number;
  median: number;
  p05: number;
  p25: number;
  p75: number;
  p95: number;
  iqr: number;
}

export interface DownsideProfile {
  downsideDeviation: number;
  sortino: number;
  omega: number;
  gainLossRatio: number;
  ulcerIndex: number;
  painIndex: number;
}

export interface DrawdownProfile {
  maxDrawdown: number;
  longestUnderwater: number;
  averageRecovery: number;
  currentDrawdown: number;
  peakIndex: number;
  troughIndex: number;
}

export function sortedCopy(values: number[]): number[] {
  const copy = values.slice();
  copy.sort((left, right) => left - right);
  return copy;
}

export function quantileSorted(ordered: number[], probability: number): number {
  if (ordered.length === 0) throw new Error('quantile of empty sample');
  const clamped = Math.min(1, Math.max(0, probability));
  if (ordered.length === 1) return ordered[0];
  const position = clamped * (ordered.length - 1);
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  if (lowerIndex === upperIndex) return ordered[lowerIndex];
  const weight = position - lowerIndex;
  return ordered[lowerIndex] * (1 - weight) + ordered[upperIndex] * weight;
}

export function mediate(values: number[]): number {
  const ordered = sortedCopy(values);
  return quantileSorted(ordered, 0.5);
}

export function dispersion(values: number[]): Dispersion {
  const n = values.length;
  if (n === 0) throw new Error('dispersion of empty sample');
  let total = 0;
  for (const value of values) total += value;
  const mean = total / n;
  let quadratic = 0;
  for (const value of values) {
    const deviation = value - mean;
    quadratic += deviation * deviation;
  }
  const variance = n > 1 ? quadratic / (n - 1) : 0;
  const stdev = Math.sqrt(variance);
  const ordered = sortedCopy(values);
  const p05 = quantileSorted(ordered, 0.05);
  const p25 = quantileSorted(ordered, 0.25);
  const p75 = quantileSorted(ordered, 0.75);
  const p95 = quantileSorted(ordered, 0.95);
  return {
    n,
    mean,
    variance,
    stdev,
    stderr: n > 0 ? stdev / Math.sqrt(n) : 0,
    median: quantileSorted(ordered, 0.5),
    p05,
    p25,
    p75,
    p95,
    iqr: p75 - p25,
  };
}

export function downsideDeviation(values: number[], threshold: number): number {
  let accumulator = 0;
  let count = 0;
  for (const value of values) {
    if (value < threshold) {
      const shortfall = value - threshold;
      accumulator += shortfall * shortfall;
      count += 1;
    }
  }
  if (count === 0) return 0;
  return Math.sqrt(accumulator / count);
}

export function sortinoRatio(values: number[], annualizer: number): number {
  const stats = dispersion(values);
  const penalty = downsideDeviation(values, 0);
  if (penalty === 0) return stats.mean >= 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  return (stats.mean / penalty) * Math.sqrt(annualizer);
}

export function omegaRatio(values: number[], threshold: number): number {
  let gains = 0;
  let losses = 0;
  for (const value of values) {
    const excess = value - threshold;
    if (excess > 0) gains += excess;
    else losses -= excess;
  }
  if (losses === 0) return gains > 0 ? Number.POSITIVE_INFINITY : 1;
  return gains / losses;
}

export function gainLossRatio(values: number[]): number {
  let positiveSum = 0;
  let positiveCount = 0;
  let negativeSum = 0;
  let negativeCount = 0;
  for (const value of values) {
    if (value > 0) {
      positiveSum += value;
      positiveCount += 1;
    } else if (value < 0) {
      negativeSum += -value;
      negativeCount += 1;
    }
  }
  if (positiveCount === 0 || negativeCount === 0) return 0;
  const averageWin = positiveSum / positiveCount;
  const averageLoss = negativeSum / negativeCount;
  return averageLoss === 0 ? Number.POSITIVE_INFINITY : averageWin / averageLoss;
}

export function drawdownProfile(equity: number[]): DrawdownProfile {
  if (equity.length === 0) {
    return { maxDrawdown: 0, longestUnderwater: 0, averageRecovery: 0, currentDrawdown: 0, peakIndex: 0, troughIndex: 0 };
  }
  let peak = equity[0];
  let peakIndex = 0;
  let worst = 0;
  let worstPeak = 0;
  let worstTrough = 0;
  let underwater = 0;
  let longest = 0;
  const recoverySpans: number[] = [];
  let pendingPeak = -1;
  for (let index = 0; index < equity.length; index += 1) {
    const level = equity[index];
    if (level >= peak) {
      if (pendingPeak >= 0) {
        recoverySpans.push(index - pendingPeak);
        pendingPeak = -1;
      }
      peak = level;
      peakIndex = index;
      underwater = 0;
      continue;
    }
    underwater += 1;
    if (underwater > longest) longest = underwater;
    if (pendingPeak < 0) pendingPeak = peakIndex;
    const decline = (peak - level) / peak;
    if (decline > worst) {
      worst = decline;
      worstPeak = peakIndex;
      worstTrough = index;
    }
  }
  const tail = equity[equity.length - 1];
  const current = peak > 0 ? (peak - tail) / peak : 0;
  const averageRecovery = recoverySpans.length === 0
    ? 0
    : recoverySpans.reduce((sum, span) => sum + span, 0) / recoverySpans.length;
  return {
    maxDrawdown: worst,
    longestUnderwater: longest,
    averageRecovery,
    currentDrawdown: current,
    peakIndex: worstPeak,
    troughIndex: worstTrough,
  };
}

export function ulcerIndex(equity: number[]): number {
  if (equity.length === 0) return 0;
  let peak = equity[0];
  let squared = 0;
  for (const level of equity) {
    if (level > peak) peak = level;
    const decline = peak > 0 ? (peak - level) / peak : 0;
    squared += decline * decline;
  }
  return Math.sqrt(squared / equity.length);
}

export function painIndex(equity: number[]): number {
  if (equity.length === 0) return 0;
  let peak = equity[0];
  let accumulated = 0;
  for (const level of equity) {
    if (level > peak) peak = level;
    accumulated += peak > 0 ? (peak - level) / peak : 0;
  }
  return accumulated / equity.length;
}

export function downsideProfile(values: number[], annualizer: number): DownsideProfile {
  const equity: number[] = [];
  let running = 1;
  for (const value of values) {
    running *= 1 + value;
    equity.push(running);
  }
  return {
    downsideDeviation: downsideDeviation(values, 0),
    sortino: sortinoRatio(values, annualizer),
    omega: omegaRatio(values, 0),
    gainLossRatio: gainLossRatio(values),
    ulcerIndex: ulcerIndex(equity),
    painIndex: painIndex(equity),
  };
}

export interface CalibrationBin {
  lower: number;
  upper: number;
  count: number;
  forecastMean: number;
  observedRate: number;
  gap: number;
}

export function calibrationBins(forecasts: number[], outcomes: number[], binCount: number): CalibrationBin[] {
  if (forecasts.length !== outcomes.length) throw new Error('forecast/outcome length mismatch');
  const bins: CalibrationBin[] = [];
  const width = 1 / binCount;
  for (let index = 0; index < binCount; index += 1) {
    const lower = index * width;
    const upper = index === binCount - 1 ? 1.0000001 : (index + 1) * width;
    let count = 0;
    let forecastTotal = 0;
    let outcomeTotal = 0;
    for (let cursor = 0; cursor < forecasts.length; cursor += 1) {
      const forecast = forecasts[cursor];
      if (forecast >= lower && forecast < upper) {
        count += 1;
        forecastTotal += forecast;
        outcomeTotal += outcomes[cursor];
      }
    }
    const forecastMean = count === 0 ? 0 : forecastTotal / count;
    const observedRate = count === 0 ? 0 : outcomeTotal / count;
    bins.push({ lower, upper: Math.min(1, upper), count, forecastMean, observedRate, gap: observedRate - forecastMean });
  }
  return bins;
}

export function expectedCalibrationError(bins: CalibrationBin[]): number {
  let weighted = 0;
  let total = 0;
  for (const bin of bins) {
    weighted += bin.count * Math.abs(bin.gap);
    total += bin.count;
  }
  return total === 0 ? 0 : weighted / total;
}

export function brierScore(forecasts: number[], outcomes: number[]): number {
  if (forecasts.length !== outcomes.length) throw new Error('forecast/outcome length mismatch');
  if (forecasts.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < forecasts.length; index += 1) {
    const delta = forecasts[index] - outcomes[index];
    sum += delta * delta;
  }
  return sum / forecasts.length;
}

export function brierDecomposition(forecasts: number[], outcomes: number[], binCount: number): { reliability: number; resolution: number; uncertainty: number } {
  const bins = calibrationBins(forecasts, outcomes, binCount);
  const base = outcomes.reduce((sum, value) => sum + value, 0) / Math.max(1, outcomes.length);
  let reliability = 0;
  let resolution = 0;
  let total = 0;
  for (const bin of bins) {
    reliability += bin.count * bin.gap * bin.gap;
    resolution += bin.count * Math.pow(bin.observedRate - base, 2);
    total += bin.count;
  }
  return {
    reliability: total === 0 ? 0 : reliability / total,
    resolution: total === 0 ? 0 : resolution / total,
    uncertainty: base * (1 - base),
  };
}

export function logLoss(forecasts: number[], outcomes: number[]): number {
  if (forecasts.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < forecasts.length; index += 1) {
    const probability = Math.min(1 - 1e-15, Math.max(1e-15, forecasts[index]));
    sum += outcomes[index] === 1 ? -Math.log(probability) : -Math.log(1 - probability);
  }
  return sum / forecasts.length;
}

export function permutationTest(groupA: number[], groupB: number[], iterations: number, seed: number): { observed: number; pValue: number } {
  const observed = dispersion(groupA).mean - dispersion(groupB).mean;
  const pooled = groupA.concat(groupB);
  const sizeA = groupA.length;
  const generator = mulberry32(seed);
  let atLeastAsExtreme = 0;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const shuffled = pooled.slice();
    for (let cursor = shuffled.length - 1; cursor > 0; cursor -= 1) {
      const target = Math.floor(generator() * (cursor + 1));
      const swap = shuffled[cursor];
      shuffled[cursor] = shuffled[target];
      shuffled[target] = swap;
    }
    let sumA = 0;
    let sumB = 0;
    for (let cursor = 0; cursor < shuffled.length; cursor += 1) {
      if (cursor < sizeA) sumA += shuffled[cursor];
      else sumB += shuffled[cursor];
    }
    const meanA = sumA / sizeA;
    const meanB = sumB / (shuffled.length - sizeA);
    if (Math.abs(meanA - meanB) >= Math.abs(observed)) atLeastAsExtreme += 1;
  }
  return { observed, pValue: (atLeastAsExtreme + 1) / (iterations + 1) };
}

export function bootstrapInterval(values: number[], iterations: number, confidence: number, seed: number): { lower: number; upper: number; median: number } {
  if (values.length === 0) return { lower: 0, upper: 0, median: 0 };
  const generator = mulberry32(seed);
  const estimates: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let total = 0;
    for (let draw = 0; draw < values.length; draw += 1) {
      total += values[Math.floor(generator() * values.length)];
    }
    estimates.push(total / values.length);
  }
  const ordered = sortedCopy(estimates);
  const tail = (1 - confidence) / 2;
  return {
    lower: quantileSorted(ordered, tail),
    upper: quantileSorted(ordered, 1 - tail),
    median: quantileSorted(ordered, 0.5),
  };
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return function next(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let produced = state;
    produced = Math.imul(produced ^ (produced >>> 15), produced | 1);
    produced ^= produced + Math.imul(produced ^ (produced >>> 7), produced | 61);
    return ((produced ^ (produced >>> 14)) >>> 0) / 4294967296;
  };
}

export function autocorrelation(values: number[], lag: number): number {
  if (lag <= 0 || lag >= values.length) return 0;
  const stats = dispersion(values);
  let covariance = 0;
  for (let index = lag; index < values.length; index += 1) {
    covariance += (values[index] - stats.mean) * (values[index - lag] - stats.mean);
  }
  covariance /= values.length - lag;
  return stats.variance === 0 ? 0 : covariance / stats.variance;
}

export function varianceInflation(values: number[]): number {
  let aggregate = 1;
  for (let lag = 1; lag < Math.min(10, values.length); lag += 1) {
    aggregate += 2 * (1 - lag / 10) * autocorrelation(values, lag);
  }
  return Math.max(1, aggregate);
}

export function effectiveSampleSize(values: number[]): number {
  const inflation = varianceInflation(values);
  return values.length / inflation;
}

export function summariseValidation(values: number[], annualizer: number): Record<string, number> {
  const stats = dispersion(values);
  const profile = downsideProfile(values, annualizer);
  const equity: number[] = [];
  let running = 100;
  for (const value of values) {
    running *= 1 + value;
    equity.push(running);
  }
  const drawdowns = drawdownProfile(equity);
  return {
    samples: stats.n,
    mean: stats.mean,
    stdev: stats.stdev,
    stderr: stats.stderr,
    sharpe: stats.stdev === 0 ? 0 : (stats.mean / stats.stdev) * Math.sqrt(annualizer),
    sortino: profile.sortino,
    omega: profile.omega,
    gainLoss: profile.gainLossRatio,
    maxDrawdown: drawdowns.maxDrawdown,
    ulcer: profile.ulcerIndex,
    autocorrelation1: autocorrelation(values, 1),
    effectiveSamples: effectiveSampleSize(values),
  };
}
