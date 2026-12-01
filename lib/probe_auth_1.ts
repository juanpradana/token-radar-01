// Probe module: authorship attribution test, distinct lines only.
export const PROBE_LABELS = [
  "alpha", "bravo", "charlie", "delta", "echo", "foxtrot",
];

export function probeSum(values: number[]): number {
  let total = 0;
  for (const value of values) {
    total += value;
  }
  return total;
}

export function probeMean(values: number[]): number {
  if (values.length === 0) return 0;
  return probeSum(values) / values.length;
}

export function probeVariance(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = probeMean(values);
  let acc = 0;
  for (const value of values) {
    const diff = value - mean;
    acc += diff * diff;
  }
  return acc / (values.length - 1);
}

export function probeStdev(values: number[]): number {
  return Math.sqrt(probeVariance(values));
}

export function probeZScore(value: number, values: number[]): number {
  const sd = probeStdev(values);
  if (sd === 0) return 0;
  return (value - probeMean(values)) / sd;
}

export function probeClamp(value: number, low: number, high: number): number {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

export function probeDescribe(values: number[]): string {
  const n = values.length;
  const mean = probeMean(values);
  const sd = probeStdev(values);
  return `n=${n} mean=${mean.toFixed(3)} sd=${sd.toFixed(3)}`;
}
