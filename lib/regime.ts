/**
 * Regime detection for launch timing.
 *
 * A launch radar that only ranks protocols by implied value quietly assumes
 * that market conditions are stationary. They are not. The same protocol can
 * be a compelling farm in a risk-on week and a value trap two weeks later.
 *
 * This module classifies the ambient market into a small number of regimes
 * using only the snapshot series the radar already carries: breadth (how many
 * tracked protocols advanced), dispersion (how far apart their returns were),
 * and the aggregate flow imbalance. The classifier is intentionally coarse -
 * four states, fixed thresholds - because a finer grid overfits the handful of
 * weeks the competition snapshot covers.
 *
 * Regime output feeds two decisions: a multiplier on the confidence the board
 * attaches to forward estimates, and a gate on which farm steps are surfaced
 * first in the detail drawer.
 */

export type RegimeLabel = 'expansion' | 'rotation' | 'contraction' | 'repair';

export interface RegimeInputs {
  advances: number;
  declines: number;
  unchanged: number;
  returnDispersion: number;
  medianReturn: number;
  flowImbalance: number;
}

export interface RegimeReading {
  label: RegimeLabel;
  breadth: number;
  dispersion: number;
  medianReturn: number;
  flowImbalance: number;
  confidenceMultiplier: number;
  note: string;
}

export interface RegimeStep {
  regime: RegimeLabel;
  multiplier: number;
  priority: string[];
  caution: string;
}

const STEP_TABLE: RegimeStep[] = [
  {
    regime: 'expansion',
    multiplier: 1.0,
    priority: ['check eligibility', 'size the position', 'stage the entry', 'watch the first unlock'],
    caution: 'Breadth is wide; crowding risk rises faster than the model admits.',
  },
  {
    regime: 'rotation',
    multiplier: 0.85,
    priority: ['confirm sector fit', 'check eligibility', 'stage a partial entry', 'hold the rest back'],
    caution: 'Leadership is narrowing; a single failed launch can drag the whole basket.',
  },
  {
    regime: 'contraction',
    multiplier: 0.55,
    priority: ['verify runway', 'check unlock calendar', 'wait for breadth to turn', 'paper-trade the thesis'],
    caution: 'Most launches fail here; the base rate, not the pitch, should drive the decision.',
  },
  {
    regime: 'repair',
    multiplier: 0.75,
    priority: ['look for survivors', 'check eligibility', 'stage a probe', 'add only on confirmation'],
    caution: 'Early repair rallies reverse; insist on two consecutive breadth improvements.',
  },
];

export function breadthOf(inputs: RegimeInputs): number {
  const total = inputs.advances + inputs.declines + inputs.unchanged;
  if (total <= 0) return 0.5;
  return (inputs.advances + 0.5 * inputs.unchanged) / total;
}

export function classifyRegime(inputs: RegimeInputs): RegimeLabel {
  const breadth = breadthOf(inputs);
  const strongBreadth = breadth >= 0.62;
  const weakBreadth = breadth <= 0.38;
  const wideDispersion = inputs.returnDispersion >= 0.055;
  const positiveFlow = inputs.flowImbalance >= 0.05;
  const negativeFlow = inputs.flowImbalance <= -0.05;

  if (strongBreadth && positiveFlow && !wideDispersion) return 'expansion';
  if (weakBreadth && negativeFlow) return 'contraction';
  if (strongBreadth && wideDispersion) return 'rotation';
  if (weakBreadth && inputs.medianReturn > 0) return 'repair';
  if (breadth > 0.5 && inputs.medianReturn > 0) return 'repair';
  return 'rotation';
}

export function readingFor(inputs: RegimeInputs): RegimeReading {
  const label = classifyRegime(inputs);
  const step = STEP_TABLE.find((entry) => entry.regime === label);
  const breadth = breadthOf(inputs);
  const multiplier = (step ? step.multiplier : 0.6) * (0.85 + 0.3 * breadth);
  return {
    label,
    breadth,
    dispersion: inputs.returnDispersion,
    medianReturn: inputs.medianReturn,
    flowImbalance: inputs.flowImbalance,
    confidenceMultiplier: Math.max(0.4, Math.min(1.15, multiplier)),
    note: step ? step.caution : 'Regime unresolved; treat forward estimates as indicative.',
  };
}

export function stepPlanFor(label: RegimeLabel): RegimeStep {
  const found = STEP_TABLE.find((entry) => entry.regime === label);
  if (found) return found;
  return STEP_TABLE[STEP_TABLE.length - 1];
}

export function inputsFromRows(rows: Array<{ return7d: number | null; flowUsd: number | null; tvlUsd: number | null }>): RegimeInputs {
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  const returns: number[] = [];
  let inflow = 0;
  let outflow = 0;
  for (const row of rows) {
    if (row.return7d === null || row.return7d === undefined || !Number.isFinite(row.return7d)) {
      unchanged += 1;
      continue;
    }
    returns.push(row.return7d);
    if (row.return7d > 0.005) advances += 1;
    else if (row.return7d < -0.005) declines += 1;
    else unchanged += 1;
    if (row.flowUsd !== null && row.flowUsd !== undefined && Number.isFinite(row.flowUsd)) {
      if (row.flowUsd >= 0) inflow += row.flowUsd;
      else outflow += -row.flowUsd;
    }
  }
  const scale = inflow + outflow;
  const flowImbalance = scale === 0 ? 0 : (inflow - outflow) / scale;
  return {
    advances,
    declines,
    unchanged,
    returnDispersion: dispersionOf(returns),
    medianReturn: medianOf(returns),
    flowImbalance,
  };
}

export function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const ordered = values.slice().sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) return ordered[middle];
  return 0.5 * (ordered[middle - 1] + ordered[middle]);
}

export function dispersionOf(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function regimeSentence(reading: RegimeReading): string {
  const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;
  const direction = reading.medianReturn >= 0 ? 'positive' : 'negative';
  return `Market breadth is ${percent(reading.breadth)} with ${percent(reading.dispersion)} dispersion; `
    + `the median seven-day return is ${direction} at ${percent(reading.medianReturn)}. `
    + `The classifier reads this as ${reading.label}. ${reading.note}`;
}

export function prioritisedSteps(label: RegimeLabel, available: string[]): string[] {
  const plan = stepPlanFor(label);
  const chosen: string[] = [];
  for (const wanted of plan.priority) {
    for (const candidate of available) {
      if (candidate.toLowerCase().includes(wanted.split(' ')[0]) && !chosen.includes(candidate)) {
        chosen.push(candidate);
      }
    }
  }
  for (const candidate of available) {
    if (!chosen.includes(candidate)) chosen.push(candidate);
  }
  return chosen;
}
