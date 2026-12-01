/**
 * Attribution analysis for the Token Radar scoring model.
 *
 * The implied-value model is a regression on log TVL, log market cap, age,
 * cohort membership and peer multiples. A single R-squared hides which factors
 * actually explain the cross-section. This module decomposes the model's
 * predictions into factor contributions so the board can surface the dominant
 * drivers for each protocol.
 *
 * All routines are pure: they accept the model's design matrix and coefficient
 * vector and return additive attributions. No side effects.
 */

export interface FactorContribution {
  factor: string;
  contribution: number;
  share: number;
}

export interface AttributionResult {
  protocol: string;
  predictedLogValue: number;
  contributions: FactorContribution[];
  residual: number;
}

export interface FactorSummary {
  factor: string;
  meanContribution: number;
  meanShare: number;
  stdevShare: number;
  positiveFraction: number;
}

export function shapleyDecompose(
  coefficients: number[],
  designRow: number[],
  featureNames: string[]
): FactorContribution[] {
  if (coefficients.length !== designRow.length || coefficients.length !== featureNames.length) {
    throw new Error('dimension mismatch in shapleyDecompose');
  }
  const contributions: FactorContribution[] = [];
  let total = 0;
  for (let index = 0; index < coefficients.length; index += 1) {
    const value = coefficients[index] * designRow[index];
    total += value;
    contributions.push({ factor: featureNames[index], contribution: value, share: 0 });
  }
  if (total === 0) return contributions.map((c) => ({ ...c, share: 0 }));
  for (const c of contributions) c.share = c.contribution / total;
  return contributions;
}

export function shapleyForAll(
  coefficients: number[],
  designMatrix: number[][],
  featureNames: string[],
  protocolNames: string[]
): AttributionResult[] {
  if (designMatrix.length !== protocolNames.length) {
    throw new Error('protocol name count must match design matrix rows');
  }
  const results: AttributionResult[] = [];
  for (let row = 0; row < designMatrix.length; row += 1) {
    const contribs = shapleyDecompose(coefficients, designMatrix[row], featureNames);
    const predicted = contribs.reduce((sum, c) => sum + c.contribution, 0);
    results.push({
      protocol: protocolNames[row],
      predictedLogValue: predicted,
      contributions: contribs,
      residual: 0,
    });
  }
  return results;
}

export function summariseFactors(attributions: AttributionResult[]): FactorSummary[] {
  if (attributions.length === 0) return [];
  const factorNames = attributions[0].contributions.map((c) => c.factor);
  const summaries: FactorSummary[] = [];
  for (const factor of factorNames) {
    let sumContribution = 0;
    let sumShare = 0;
    let positiveCount = 0;
    for (const attr of attributions) {
      const entry = attr.contributions.find((c) => c.factor === factor);
      if (!entry) continue;
      sumContribution += entry.contribution;
      sumShare += entry.share;
      if (entry.contribution > 0) positiveCount += 1;
    }
    const n = attributions.length;
    const meanShare = sumShare / n;
    let varianceShare = 0;
    for (const attr of attributions) {
      const entry = attr.contributions.find((c) => c.factor === factor);
      if (!entry) continue;
      const delta = entry.share - meanShare;
      varianceShare += delta * delta;
    }
    const stdevShare = Math.sqrt(varianceShare / n);
    summaries.push({
      factor,
      meanContribution: sumContribution / n,
      meanShare,
      stdevShare,
      positiveFraction: positiveCount / n,
    });
  }
  return summaries.sort((a, b) => Math.abs(b.meanShare) - Math.abs(a.meanShare));
}

export interface AlphaDecomposition {
  alpha: number;
  betaExposure: Record<string, number>;
  residual: number;
  rSquared: number;
}

export function alphaDecomposition(
  returns: number[],
  factorReturns: Record<string, number[]>
): AlphaDecomposition {
  const factors = Object.keys(factorReturns);
  const n = returns.length;
  if (n === 0 || factors.length === 0) {
    return { alpha: 0, betaExposure: {}, residual: 0, rSquared: 0 };
  }
  for (const factor of factors) {
    if (factorReturns[factor].length !== n) throw new Error('factor return length mismatch');
  }
  const y = returns;
  const x: number[][] = [];
  for (let i = 0; i < n; i += 1) {
    const row = [1];
    for (const factor of factors) row.push(factorReturns[factor][i]);
    x.push(row);
  }
  const coefs = ols(x, y);
  const alpha = coefs[0];
  const betaExposure: Record<string, number> = {};
  for (let j = 0; j < factors.length; j += 1) betaExposure[factors[j]] = coefs[j + 1];
  const predicted = x.map((row) => row.reduce((sum, val, idx) => sum + val * coefs[idx], 0));
  const ssTotal = y.reduce((sum, val) => sum + (val - mean(y)) ** 2, 0);
  const ssResidual = y.reduce((sum, val, i) => sum + (val - predicted[i]) ** 2, 0);
  return {
    alpha,
    betaExposure,
    residual: ssResidual / n,
    rSquared: ssTotal === 0 ? 0 : 1 - ssResidual / ssTotal,
  };
}

export function ols(design: number[], targets: number[]): number[] {
  const k = design[0].length;
  const n = design.length;
  const xtx: number[][] = Array.from({ length: k }, () => Array(k).fill(0));
  const xty: number[] = Array(k).fill(0);
  for (let i = 0; i < n; i += 1) {
    for (let a = 0; a < k; a += 1) {
      xty[a] += design[i][a] * targets[i];
      for (let b = 0; b < k; b += 1) xtx[a][b] += design[i][a] * design[i][b];
    }
  }
  return solveLinear(xtx, xty);
}

export function solveLinear(a: number[][], b: number[]): number[] {
  const n = a.length;
  const aug = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[pivot][col])) pivot = row;
    }
    if (Math.abs(aug[pivot][col]) < 1e-12) return Array(n).fill(0);
    if (pivot !== col) [aug[col], aug[pivot]] = [aug[pivot], aug[col]];
    const pivVal = aug[col][col];
    for (let j = col; j <= n; j += 1) aug[col][j] /= pivVal;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = aug[row][col];
      for (let j = col; j <= n; j += 1) aug[row][j] -= factor * aug[col][j];
    }
  }
  return aug.map((row) => row[n]);
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, val) => sum + val, 0) / values.length;
}
