// Token Radar 01 — Out-of-Sample Backtest & Validation Engine
// Pure TypeScript, zero deps. Runs offline on the sealed snapshot.

import type { Snapshot, ModelValidationStats } from "./model.ts";

export interface BacktestConfig {
  windows: number;
  minTrain: number;
  stepMonths: number;
  quantiles: number[];
}

export interface BacktestResult {
  config: BacktestConfig;
  asOf: string;
  folds: BacktestFold[];
  aggregate: BacktestAggregate;
}

export interface BacktestFold {
  trainStartIdx: number;
  trainEndIdx: number;
  testStartIdx: number;
  testEndIdx: number;
  trainProtocolCount: number;
  testProtocolCount: number;
  peerMultiple: number;
  olsSlope: number;
  olsIntercept: number;
  olsR2: number;
  spearmanRho: number | null;
  ndcgAt10: number | null;
  calibration: CalibrationPoint[];
  brier: BrierDecomposition;
}

export interface CalibrationPoint {
  quantile: number;
  predictedPct: number;
  actualPct: number;
  count: number;
}

export interface BrierDecomposition {
  reliability: number;
  resolution: number;
  uncertainty: number;
  total: number;
}

export interface BacktestAggregate {
  meanSpearman: number | null;
  meanNdcg10: number | null;
  meanBrier: number;
  meanR2: number;
  peerMultipleStability: number; // CV of peerMultiple across folds
}

const DEFAULT_CONFIG: BacktestConfig = {
  windows: 5,
  minTrain: 60,
  stepMonths: 3,
  quantiles: [0.1, 0.25, 0.5, 0.75, 0.9],
};

function ols(x: number[], y: number[]): { slope: number; intercept: number; r2: number } {
  const n = x.length;
  if (n < 2) return { slope: 0, intercept: 0, r2: 0 };
  const sumX = x.reduce((a, b) => a + b, 0);
  const sumY = y.reduce((a, b) => a + b, 0);
  const sumXY = x.reduce((a, b, i) => a + b * y[i], 0);
  const sumX2 = x.reduce((a, b) => a + b * b, 0);
  const sumY2 = y.reduce((a, b) => a + b * b, 0);
  const denom = n * sumX2 - sumX * sumX;
  if (denom === 0) return { slope: 0, intercept: sumY / n, r2: 0 };
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const ssTot = sumY2 - sumY * sumY / n;
  const ssReg = slope * slope * (sumX2 - sumX * sumX / n);
  const r2 = ssTot > 0 ? Math.max(0, Math.min(1, ssReg / ssTot)) : 0;
  return { slope, intercept, r2 };
}

function spearman(a: number[], b: number[]): number | null {
  const n = a.length;
  if (n < 2) return null;
  const ra = rankArray(a);
  const rb = rankArray(b);
  const d2 = ra.reduce((s, v, i) => s + (v - rb[i]) ** 2, 0);
  return 1 - (6 * d2) / (n * (n * n - 1));
}

function rankArray(arr: number[]): number[] {
  const indexed = arr.map((v, i) => ({ v, i }));
  indexed.sort((x, y) => x.v - y.v);
  const ranks = new Array(arr.length);
  const n = arr.length;
  for (let i = 0; i < n; ) {
    const j = i;
    while (j < n && indexed[j].v === indexed[i].v) j++;
    const avgRank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) ranks[indexed[k].i] = avgRank;
    i = j;
  }
  return ranks;
}

function ndcgAtK(pred: number[], actual: number[], k: number): number | null {
  const n = pred.length;
  if (n === 0) return null;
  const indices = Array.from({ length: n }, (_, i) => i);
  indices.sort((i, j) => pred[j] - pred[i]);
  const ideal = Array.from({ length: n }, (_, i) => i);
  ideal.sort((i, j) => actual[j] - actual[i]);
  const dcg = indices.slice(0, k).reduce((sum, idx, i) => sum + actual[idx] / Math.log2(i + 2), 0);
  const idcg = ideal.slice(0, k).reduce((sum, idx, i) => sum + actual[idx] / Math.log2(i + 2), 0);
  return idcg > 0 ? dcg / idcg : 0;
}

function calibrationCurve(
  pred: number[],
  actual: number[],
  quantiles: number[]
): CalibrationPoint[] {
  const n = pred.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => pred[j] - pred[i]);
  const results: CalibrationPoint[] = [];
  for (const q of quantiles) {
    const cutoff = Math.floor(n * q);
    const top = order.slice(0, cutoff);
    const predictedPct = top.reduce((s, i) => s + pred[i], 0) / (cutoff || 1);
    const actualPct = top.reduce((s, i) => s + actual[i], 0) / (cutoff || 1);
    results.push({ quantile: q, predictedPct, actualPct, count: cutoff });
  }
  return results;
}

function brierDecomposition(
  predProb: number[],
  actualBinary: number[]
): BrierDecomposition {
  const n = predProb.length;
  if (n === 0) return { reliability: 0, resolution: 0, uncertainty: 0, total: 0 };
  const binCount = 10;
  const bins: { sumP: number; sumY: number; count: number }[] = Array.from({ length: binCount }, () => ({ sumP: 0, sumY: 0, count: 0 }));
  for (let i = 0; i < n; i++) {
    const bin = Math.min(binCount - 1, Math.floor(predProb[i] * binCount));
    bins[bin].sumP += predProb[i];
    bins[bin].sumY += actualBinary[i];
    bins[bin].count++;
  }
  const yBar = actualBinary.reduce((a, b) => a + b, 0) / n;
  let reliability = 0, resolution = 0;
  for (const b of bins) {
    if (b.count === 0) continue;
    const pBar = b.sumP / b.count;
    const yBarBin = b.sumY / b.count;
    reliability += b.count * (pBar - yBarBin) ** 2;
    resolution += b.count * (yBarBin - yBar) ** 2;
  }
  reliability /= n;
  resolution /= n;
  const uncertainty = yBar * (1 - yBar);
  return { reliability, resolution, uncertainty, total: reliability - resolution + uncertainty };
}

/**
 * Run rolling-window backtest on the snapshot's tokenized protocols.
 * Treats `listed_at` as time axis; folds advance by stepMonths.
 */
export function runBacktest(
  snapshot: Snapshot,
  config: Partial<BacktestConfig> = {}
): BacktestResult {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const tokenized = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.listed_at !== null)
    .map((p) => ({
      ...p,
      listedTs: Date.parse(p.listed_at! + "T00:00:00Z"),
      logTvl: Math.log(p.tvl_usd),
      logMcap: Math.log(p.mcap_usd!),
    }))
    .sort((a, b) => a.listedTs - b.listedTs);

  if (tokenized.length < cfg.minTrain + 10) {
    return { config: cfg, asOf: snapshot.as_of, folds: [], aggregate: emptyAggregate() };
  }

  const startTs = tokenized[0].listedTs;
  const endTs = tokenized[tokenized.length - 1].listedTs;
  const stepMs = cfg.stepMonths * 30 * 86_400_000;
  const foldCount = Math.max(1, Math.floor((endTs - startTs - cfg.minTrain * 86_400_000 * 30) / stepMs) + 1);
  const actualFolds = Math.min(cfg.windows, foldCount);

  const folds: BacktestFold[] = [];

  for (let f = 0; f < actualFolds; f++) {
    const trainEndTs = startTs + (cfg.minTrain + f * cfg.stepMonths) * 30 * 86_400_000;
    const testEndTs = trainEndTs + cfg.stepMonths * 30 * 86_400_000;

    const train = tokenized.filter((p) => p.listedTs <= trainEndTs);
    const test = tokenized.filter((p) => p.listedTs > trainEndTs && p.listedTs <= testEndTs);

    if (train.length < 20 || test.length < 5) continue;

    const xTrain = train.map((p) => p.logTvl);
    const yTrain = train.map((p) => p.logMcap);
    const { slope, intercept, r2 } = ols(xTrain, yTrain);

    const peerMultiple = Math.exp(intercept);

    const xTest = test.map((p) => p.logTvl);
    const yTest = test.map((p) => p.logMcap);
    const yPred = xTest.map((x) => intercept + slope * x);

    const spearmanRho = spearman(yPred, yTest);
    const ndcg10 = ndcgAtK(yPred, yTest, 10);

    const actualPct = test.map((p, i) => (yTest[i] > yPred[i] ? 1 : 0));
    const predProb = test.map((p, i) => 1 / (1 + Math.exp(-(yPred[i] - yTest[i]))));
    const cal = calibrationCurve(predProb, actualPct, cfg.quantiles);
    const brier = brierDecomposition(predProb, actualPct);

    folds.push({
      trainStartIdx: 0,
      trainEndIdx: train.length - 1,
      testStartIdx: train.length,
      testEndIdx: train.length + test.length - 1,
      trainProtocolCount: train.length,
      testProtocolCount: test.length,
      peerMultiple,
      olsSlope: slope,
      olsIntercept: intercept,
      olsR2: r2,
      spearmanRho,
      ndcgAt10: ndcg10,
      calibration: cal,
      brier,
    });
  }

  const agg = aggregateFolds(folds);
  return { config: cfg, asOf: snapshot.as_of, folds, aggregate: agg };
}

function aggregateFolds(folds: BacktestFold[]): BacktestAggregate {
  if (folds.length === 0) return emptyAggregate();
  const n = folds.length;
  const spearmanVals = folds.map((f) => f.spearmanRho).filter((x): x is number => x !== null);
  const ndcgVals = folds.map((f) => f.ndcgAt10).filter((x): x is number => x !== null);
  const brierVals = folds.map((f) => f.brier.total);
  const r2Vals = folds.map((f) => f.olsR2);
  const peerVals = folds.map((f) => f.peerMultiple);
  const peerMean = peerVals.reduce((a, b) => a + b, 0) / peerVals.length;
  const peerStd = Math.sqrt(peerVals.reduce((a, b) => a + (b - peerMean) ** 2, 0) / peerVals.length);
  return {
    meanSpearman: spearmanVals.length ? spearmanVals.reduce((a, b) => a + b, 0) / spearmanVals.length : null,
    meanNdcg10: ndcgVals.length ? ndcgVals.reduce((a, b) => a + b, 0) / ndcgVals.length : null,
    meanBrier: brierVals.reduce((a, b) => a + b, 0) / brierVals.length,
    meanR2: r2Vals.reduce((a, b) => a + b, 0) / r2Vals.length,
    peerMultipleStability: peerMean > 0 ? peerStd / peerMean : 0,
  };
}

function emptyAggregate(): BacktestAggregate {
  return { meanSpearman: null, meanNdcg10: null, meanBrier: 0, meanR2: 0, peerMultipleStability: 0 };
}

/**
 * Merge backtest aggregate into ModelValidationStats for dossier inclusion.
 */
export function mergeBacktestIntoValidation(
  base: ModelValidationStats,
  backtest: BacktestResult
): ModelValidationStats {
  return {
    ...base,
    miss_multiplicative: {
      ...base.miss_multiplicative,
      model_walkforward: backtest.aggregate.meanBrier ?? base.miss_multiplicative.model_walkforward,
      walkforward_n: backtest.folds.length,
    },
    scenario: {
      ...base.scenario,
      estimated_hours: Math.max(base.scenario.estimated_hours, backtest.folds.length * 0.5),
    },
  };
}
