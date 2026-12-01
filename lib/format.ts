// Token Radar 01: shared display formatting. No runtime dependencies.
const UNITS: Array<[number, string]> = [
  [1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "k"],
];

export function usd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  for (const [scale, suffix] of UNITS) {
    if (Math.abs(value) >= scale) {
      const scaled = value / scale;
      const digits = Math.abs(scaled) >= 100 ? 0 : Math.abs(scaled) >= 10 ? 1 : 2;
      return `$${scaled.toFixed(digits)}${suffix}`;
    }
  }
  return `$${Math.round(value)}`;
}

export function pct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

export function multiple(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? "—" : `${value.toFixed(digits)}x`;
}

export function age(days: number | null | undefined): string {
  if (days === null || days === undefined || !Number.isFinite(days)) return "unknown";
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${(days / 365).toFixed(days >= 3650 ? 0 : 1)}y`;
}
