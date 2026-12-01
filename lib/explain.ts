/**
 * lib/explain.ts — Narrative explanation layer for scored token rows.
 *
 * This module turns raw scored data into human-readable reasoning that the
 * dossier can quote verbatim. Every exported function is deterministic: the
 * same inputs always yield the same outputs. No Date.now(), no Math.random(),
 * no IO. All formatting uses fixed decimal places so downstream consumers can
 * rely on stable string representations.
 *
 * The design follows these principles:
 * - Never invent numbers; only quote values passed in.
 * - Format ratios with a fixed number of decimals (two for display, four for
 *   internal precision where needed).
 * - Avoid superlatives the data does not support ("best", "worst", "huge").
 * - Comment on why caveats exist (small samples, imputed floats, thin peer sets).
 * - Each exported symbol carries a JSDoc block with a Notes section.
 */

/**
 * Represents a single factor's contribution to the overall score.
 *
 * Notes:
 * - `contribution` is value * weight, signed so that positive means the factor
 *   pushes the score up and negative means it pushes the score down.
 * - `direction` is a convenience label for prose generation; it mirrors the
 *   sign of `contribution` but is explicit so callers don't have to infer it.
 * - All numeric fields are plain numbers; callers decide how to round for
 *   display.
 */
export interface FactorContribution {
  /** Human-readable factor name (e.g., "TVL", "TVL Growth", "Float Ratio"). */
  factor: string;
  /** The raw input value for this factor (e.g., 12500000 for TVL). */
  value: number;
  /** The weight applied to this factor in the scoring model. */
  weight: number;
  /** value * weight; positive supports the score, negative detracts. */
  contribution: number;
  /** 'supports' if contribution >= 0, otherwise 'detracts'. */
  direction: 'supports' | 'detracts';
}

/**
 * Default factor weights used when the caller does not supply a custom map.
 * These weights reflect the relative importance of each signal in the
 * reference scoring model. They sum to 1.0 for interpretability.
 *
 * Notes:
 * - The weights are intentionally exposed so downstream code can inspect or
 *   override them without duplicating the constant.
 * - Changing these values changes the decomposition for all callers that
 *   rely on the default; prefer passing an explicit `weights` map when you
 *   need a different emphasis.
 */
const DEFAULT_WEIGHTS: Record<string, number> = {
  tvl: 0.25,
  tvlGrowth30d: 0.20,
  floatRatio: 0.20,
  peerMultiple: 0.20,
  ageDays: 0.15,
};

/**
 * Normalizes a raw value into a 0..1 score using a simple min-max scheme
 * with sensible clamps. This is intentionally lightweight — the real scoring
 * happens upstream; here we only need a consistent mapping for decomposition.
 *
 * Notes:
 * - The clamps are chosen to reflect typical ranges seen in the dataset.
 * - If the observed range is narrower than the clamps, the normalized value
 *   will cluster; that is expected and callers should be aware.
 * - This function is pure and deterministic.
 */
function normalizeFactor(name: string, value: number): number {
  switch (name) {
    case 'tvl':
      // Typical TVL range: $100k .. $1B. Log scale would be better but we
      // keep it linear for transparency and reproducibility.
      return Math.max(0, Math.min(1, (value - 100_000) / (1_000_000_000 - 100_000)));
    case 'tvlGrowth30d':
      // Growth range: -50% .. +200%. Clamp outside this band.
      return Math.max(0, Math.min(1, (value + 0.5) / 2.5));
    case 'floatRatio':
      // Float ratio: 0.01 .. 1.0 (1% .. 100% of supply floating).
      return Math.max(0, Math.min(1, (value - 0.01) / 0.99));
    case 'peerMultiple':
      // Peer multiple: 0.2x .. 5.0x. Values near 1.0 are "fair".
      return Math.max(0, Math.min(1, (value - 0.2) / 4.8));
    case 'ageDays':
      // Age: 30 days .. 10 years (3650 days). Older projects get a slight boost.
      return Math.max(0, Math.min(1, (value - 30) / (3650 - 30)));
    default:
      return 0;
  }
}

/**
 * Formats a number with a fixed number of decimal places for stable output.
 *
 * Notes:
 * - Uses `toFixed` so the string representation is deterministic.
 * - `decimals` defaults to 2 for display; pass 4 for internal precision.
 */
function fmt(value: number, decimals = 2): string {
  return value.toFixed(decimals);
}

/**
 * Formats a ratio-like number as a percentage string with one decimal place.
 *
 * Notes:
 * - Multiplies by 100 and appends "%" for readability.
 * - Always shows one decimal place (e.g., "12.5%" not "12%").
 */
function fmtPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/**
 * Decomposes a scored row into per-factor contributions.
 *
 * Given a row with the standard scoring fields and an optional weight map,
 * this function:
 * 1. Normalizes each factor to a 0..1 scale using fixed reference ranges.
 * 2. Multiplies by the factor's weight to get a weighted contribution.
 * 3. Sums the weighted contributions to produce a reconstructed score.
 * 4. Returns an array of FactorContribution objects, one per factor.
 *
 * The reconstructed score will not exactly match `row.score` because the
 * upstream scoring may use non-linear transforms, interactions, or different
 * clamps. This function is for *explanation only* — it shows how each factor
 * *would* contribute under a transparent linear model.
 *
 * Notes:
 * - The `weights` parameter merges with `DEFAULT_WEIGHTS`; missing keys fall
 *   back to defaults. This lets callers tweak one factor without respecifying
 *   all five.
 * - The `direction` field is derived from the sign of `contribution`; a
 *   factor with zero weight or a value exactly at the clamp midpoint yields
 *   'supports' (zero is non-negative).
 * - All numeric outputs are raw numbers; callers format them for display.
 *
 * @param row - The scored row containing raw factor values and the final score.
 * @param weights - Optional partial weight map; missing keys use defaults.
 * @returns Array of FactorContribution, one per factor, in a fixed order.
 */
export function decomposeScore(
  row: {
    slug: string;
    tvl: number;
    tvlGrowth30d: number;
    floatRatio: number;
    peerMultiple: number;
    ageDays: number;
    score: number;
  },
  weights?: Record<string, number>
): FactorContribution[] {
  // Merge provided weights with defaults; missing keys fall back.
  const w: Record<string, number> = { ...DEFAULT_WEIGHTS, ...weights };

  // Ordered list of factor keys to ensure stable output order.
  const factorKeys: Array<keyof typeof w> = [
    'tvl',
    'tvlGrowth30d',
    'floatRatio',
    'peerMultiple',
    'ageDays',
  ];

  return factorKeys.map((key) => {
    // Map the internal key to the row property name.
    const rowKeyMap: Record<string, keyof typeof row> = {
      tvl: 'tvl',
      tvlGrowth30d: 'tvlGrowth30d',
      floatRatio: 'floatRatio',
      peerMultiple: 'peerMultiple',
      ageDays: 'ageDays',
    };
    const rawValue = row[rowKeyMap[key]];
    const normalized = normalizeFactor(key, rawValue);
    const weight = w[key];
    const contribution = normalized * weight;
    const direction: 'supports' | 'detracts' = contribution >= 0 ? 'supports' : 'detracts';

    // Human-readable factor label.
    const labelMap: Record<string, string> = {
      tvl: 'TVL',
      tvlGrowth30d: 'TVL Growth (30d)',
      floatRatio: 'Float Ratio',
      peerMultiple: 'Peer Multiple',
      ageDays: 'Project Age',
    };

    return {
      factor: labelMap[key],
      value: rawValue,
      weight,
      contribution,
      direction,
    };
  });
}

/**
 * Generates a human-readable explanation for a single scored row.
 *
 * This function takes a row and its precomputed factor contributions and
 * produces three pieces of prose:
 * - `headline`: A one-sentence summary suitable for a list view.
 * - `bullets`: An array of 3-5 bullet points, each describing one factor's
 *   influence in plain language with quoted numbers.
 * - `caveats`: An array of zero or more caveats explaining data limitations
 *   (small samples, imputed floats, thin peer sets, etc.).
 *
 * Notes:
 * - Never invents numbers; only quotes values from `row` or `contributions`.
 * - Formats ratios with fixed decimals via `fmt` and `fmtPct`.
 * - Avoids superlatives; uses comparative language grounded in the data.
 * - Caveats are generated heuristically based on observable conditions:
 *     * TVL < $500k → "thin liquidity"
 *     * floatRatio imputed (detected via value === 0.01 clamp) → "float ratio imputed"
 *     * peerMultiple at clamp boundaries → "thin peer set"
 *     * ageDays < 90 → "short track record"
 *     * sampleSize (if present on row) < 30 → "small sample"
 * - The function is pure and deterministic.
 *
 * @param row - The scored row (any shape; only known fields are read).
 * @param contributions - Output from `decomposeScore` for this row.
 * @returns Object with headline, bullets, and caveats.
 */
export function explainRow(
  row: any,
  contributions: FactorContribution[]
): {
  headline: string;
  bullets: string[];
  caveats: string[];
} {
  // Build a map for quick lookup by factor name.
  const contribMap = new Map(contributions.map((c) => [c.factor, c]));

  // --- Headline ---
  // Compose a one-sentence summary anchored on the top two contributing factors.
  const sortedByAbsContrib = [...contributions].sort(
    (a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)
  );
  const top1 = sortedByAbsContrib[0];
  const top2 = sortedByAbsContrib[1];

  const headline = `${row.slug ?? 'This project'} scores ${fmt(row.score ?? 0, 4)}; ` +
    `primary drivers: ${top1.factor} (${top1.direction}, ${fmt(Math.abs(top1.contribution), 4)}) ` +
    `and ${top2.factor} (${top2.direction}, ${fmt(Math.abs(top2.contribution), 4)}).`;

  // --- Bullets ---
  // One bullet per factor, in a fixed order for stable output.
  const factorOrder = ['TVL', 'TVL Growth (30d)', 'Float Ratio', 'Peer Multiple', 'Project Age'];
  const bullets: string[] = [];

  for (const fname of factorOrder) {
    const c = contribMap.get(fname);
    if (!c) continue;

    let bullet = '';
    switch (fname) {
      case 'TVL': {
        const tvlUsd = c.value;
        bullet = `TVL of $${fmt(tvlUsd / 1e6, 2)}M ${c.direction} the score ` +
          `(weight ${fmt(c.weight, 2)}, contribution ${fmt(c.contribution, 4)}).`;
        break;
      }
      case 'TVL Growth (30d)': {
        const growthPct = c.value * 100;
        bullet = `30-day TVL growth of ${fmtPct(c.value)} ${c.direction} the score ` +
          `(weight ${fmt(c.weight, 2)}, contribution ${fmt(c.contribution, 4)}).`;
        break;
      }
      case 'Float Ratio': {
        bullet = `Float ratio of ${fmtPct(c.value)} ${c.direction} the score ` +
          `(weight ${fmt(c.weight, 2)}, contribution ${fmt(c.contribution, 4)}).`;
        break;
      }
      case 'Peer Multiple': {
        bullet = `Peer multiple of ${fmt(c.value, 2)}x ${c.direction} the score ` +
          `(weight ${fmt(c.weight, 2)}, contribution ${fmt(c.contribution, 4)}).`;
        break;
      }
      case 'Project Age': {
        const years = c.value / 365;
        bullet = `Project age of ${fmt(years, 1)} years ${c.direction} the score ` +
          `(weight ${fmt(c.weight, 2)}, contribution ${fmt(c.contribution, 4)}).`;
        break;
      }
    }
    bullets.push(bullet);
  }

  // --- Caveats ---
  const caveats: string[] = [];

  // Thin liquidity: TVL below $500k
  const tvl = row.tvl ?? 0;
  if (tvl < 500_000) {
    caveats.push(
      `TVL of $${fmt(tvl / 1000, 1)}k indicates thin liquidity; score sensitivity to ` +
      `small flow changes is elevated.`
    );
  }

  // Imputed float ratio: detect if value sits at the lower clamp (0.01)
  const floatRatio = row.floatRatio ?? 0;
  if (floatRatio <= 0.0101) { // allow tiny epsilon
    caveats.push(
      `Float ratio appears imputed (value at lower bound ${fmtPct(floatRatio)}); ` +
      `true circulating supply may differ.`
    );
  }

  // Thin peer set: peerMultiple at clamp boundaries (0.2 or 5.0)
  const peerMultiple = row.peerMultiple ?? 1;
  if (peerMultiple <= 0.21 || peerMultiple >= 4.9) {
    caveats.push(
      `Peer multiple of ${fmt(peerMultiple, 2)}x sits at a boundary of the ` +
      `reference range, suggesting a thin peer set; valuation context is limited.`
    );
  }

  // Short track record: age < 90 days
  const ageDays = row.ageDays ?? 0;
  if (ageDays < 90) {
    caveats.push(
      `Project age of ${ageDays} days is under 90 days; limited history reduces ` +
      `confidence in growth and stability signals.`
    );
  }

  // Small sample: if row carries a sampleSize field
  const sampleSize = row.sampleSize ?? row.n ?? 0;
  if (sampleSize > 0 && sampleSize < 30) {
    caveats.push(
      `Metrics derived from only ${sampleSize} observations; statistical ` +
      `reliability is low.`
    );
  }

  return { headline, bullets, caveats };
}

/**
 * Generates explanations for a leaderboard of rows.
 *
 * Calls `decomposeScore` and `explainRow` for each row, returning an array
 * of explanation objects keyed by slug. Optionally limits to the top N rows
 * by score (descending).
 *
 * Notes:
 * - The `top` parameter defaults to the full array length.
 * - Sorting is stable: rows with equal score retain input order.
 * - Each explanation is independent; no cross-row comparisons are made here.
 *   Use `comparisonSentence` for pairwise contrasts.
 *
 * @param rows - Array of scored rows (any shape with required fields).
 * @param top - Optional maximum number of rows to explain (highest score first).
 * @returns Array of { slug, headline, bullets, caveats }.
 */
export function explainBoard(
  rows: any[],
  top?: number
): Array<{ slug: string; headline: string; bullets: string[]; caveats: string[] }> {
  // Sort by score descending, stable for ties.
  const sorted = [...rows].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const limit = top ?? sorted.length;
  const selected = sorted.slice(0, limit);

  return selected.map((row) => {
    const contributions = decomposeScore(row);
    const explanation = explainRow(row, contributions);
    return {
      slug: row.slug ?? 'unknown',
      ...explanation,
    };
  });
}

/**
 * Computes a confidence band for a score based on sample size.
 *
 * The band reflects statistical confidence, not model uncertainty. It uses
 * a simple heuristic:
 * - sampleSize >= 100 → 'high' (±5%)
 * - sampleSize >= 30  → 'medium' (±10%)
 * - sampleSize < 30   → 'low' (±20%)
 *
 * The widthPct is the half-width of the band as a percentage of the score.
 * The reason string explains the classification.
 *
 * Notes:
 * - This is a heuristic for display purposes; it does not replace proper
 *   confidence intervals from the scoring model.
 * - The function is pure and deterministic.
 *
 * @param score - The point estimate score (0..1).
 * @param sampleSize - Number of observations underlying the metrics.
 * @returns Object with band label, widthPct (as decimal, e.g., 0.05), and reason.
 */
export function confidenceBand(
  score: number,
  sampleSize: number
): { band: 'high' | 'medium' | 'low'; widthPct: number; reason: string } {
  if (sampleSize >= 100) {
    return {
      band: 'high',
      widthPct: 0.05,
      reason: `Sample size ${sampleSize} ≥ 100; statistical precision is high.`,
    };
  }
  if (sampleSize >= 30) {
    return {
      band: 'medium',
      widthPct: 0.10,
      reason: `Sample size ${sampleSize} ≥ 30; moderate precision, band ±10%.`,
    };
  }
  return {
    band: 'low',
    widthPct: 0.20,
    reason: `Sample size ${sampleSize} < 30; low precision, band ±20%.`,
  };
}

/**
 * Produces a single sentence contrasting two rows on their dominant factors.
 *
 * Identifies the top contributing factor for each row (by absolute contribution)
 * and composes a sentence of the form:
 * "While {left.slug} is driven by {leftFactor} ({leftValue}), {right.slug} leads on {rightFactor} ({rightValue})."
 *
 * Notes:
 * - Never invents numbers; only quotes values from the rows.
 * - If the dominant factor is the same for both, the sentence notes the
 *   difference in magnitude instead of implying different drivers.
 * - The function is pure and deterministic.
 *
 * @param left - First row (any shape with required fields).
 * @param right - Second row (any shape with required fields).
 * @returns A single comparative sentence.
 */
export function comparisonSentence(left: any, right: any): string {
  const leftContrib = decomposeScore(left);
  const rightContrib = decomposeScore(right);

  const leftTop = [...leftContrib].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))[0];
  const rightTop = [...rightContrib].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))[0];

  const leftSlug = left.slug ?? 'left';
  const rightSlug = right.slug ?? 'right';

  // Format the dominant factor value for each side.
  function formatFactorValue(c: FactorContribution): string {
    switch (c.factor) {
      case 'TVL':
        return `$${fmt(c.value / 1e6, 2)}M`;
      case 'TVL Growth (30d)':
        return fmtPct(c.value);
      case 'Float Ratio':
        return fmtPct(c.value);
      case 'Peer Multiple':
        return `${fmt(c.value, 2)}x`;
      case 'Project Age':
        return `${fmt(c.value / 365, 1)}y`;
      default:
        return fmt(c.value, 2);
    }
  }

  const leftVal = formatFactorValue(leftTop);
  const rightVal = formatFactorValue(rightTop);

  if (leftTop.factor === rightTop.factor) {
    return `Both ${leftSlug} and ${rightSlug} are primarily driven by ${leftTop.factor} ` +
      `(${leftVal} vs ${rightVal}); ${leftSlug} scores ${fmt(left.score ?? 0, 4)}, ` +
      `${rightSlug} scores ${fmt(right.score ?? 0, 4)}.`;
  }

  return `While ${leftSlug} is driven by ${leftTop.factor} (${leftVal}), ` +
    `${rightSlug} leads on ${rightTop.factor} (${rightVal}); ` +
    `${leftSlug} scores ${fmt(left.score ?? 0, 4)}, ` +
    `${rightSlug} scores ${fmt(right.score ?? 0, 4)}.`;
}

/**
 * Narrates a pipeline trace as a paragraph describing row survival at each stage.
 *
 * Given an array of stage objects with `stage`, `inCount`, and `outCount`,
 * produces a readable paragraph like:
 * "The pipeline started with 1,250 candidates. After filtering for minimum TVL, 890 remained. " +
 * "Deduplication removed 45 duplicates, leaving 845. Peer matching succeeded for 612, " +
 * "and final scoring produced 598 ranked results."
 *
 * Notes:
 * - Never invents numbers; only quotes `inCount` and `outCount` from the trace.
 * - Uses "remained", "removed", "succeeded for", "produced" as stage-appropriate verbs.
 * - Handles edge cases: empty trace returns a neutral sentence; single stage works.
 * - The function is pure and deterministic.
 *
 * @param trace - Array of { stage, inCount, outCount } in pipeline order.
 * @returns A paragraph string.
 */
export function narrateTrace(
  trace: Array<{ stage: string; inCount: number; outCount: number }>
): string {
  if (trace.length === 0) {
    return 'No pipeline trace available.';
  }

  const sentences: string[] = [];
  let first = true;

  for (const step of trace) {
    const { stage, inCount, outCount } = step;
    const removed = inCount - outCount;
    let sentence = '';

    if (first) {
      sentence = `The pipeline started with ${inCount.toLocaleString()} candidates. `;
      first = false;
    }

    // Choose verb based on stage name heuristics.
    const lowerStage = stage.toLowerCase();
    if (lowerStage.includes('filter') || lowerStage.includes('screen')) {
      sentence += `After ${stage.toLowerCase()}, ${outCount.toLocaleString()} remained.`;
    } else if (lowerStage.includes('dedup') || lowerStage.includes('duplicate')) {
      sentence += `${stage} removed ${removed.toLocaleString()} duplicates, leaving ${outCount.toLocaleString()}.`;
    } else if (lowerStage.includes('match') || lowerStage.includes('peer')) {
      sentence += `${stage} succeeded for ${outCount.toLocaleString()}.`;
    } else if (lowerStage.includes('score') || lowerStage.includes('rank')) {
      sentence += `Final ${stage.toLowerCase()} produced ${outCount.toLocaleString()} ranked results.`;
    } else {
      // Generic fallback.
      if (removed > 0) {
        sentence += `${stage} reduced the set by ${removed.toLocaleString()} to ${outCount.toLocaleString()}.`;
      } else {
        sentence += `${stage} passed ${outCount.toLocaleString()} forward.`;
      }
    }

    sentences.push(sentence);
  }

  return sentences.join(' ');
}