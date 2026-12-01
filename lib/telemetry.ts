// ---------------------------------------------------------------------------
// Token Radar 01 — lib/telemetry.ts
//
// Alerting and run telemetry for the radar build. This module sits between the
// scoring pipeline (lib/scoring.ts, lib/cohort.ts) and whatever consumes a run:
// the dashboard, the CLI (lib/cli-ext.ts) or the export bundle (lib/export.ts).
//
// Two decisions shape everything below, and both are deliberate.
//
// 1. Time arrives as an injected tick, never from the system clock.
//    A radar build is a batch job with a logical timeline of its own: fetch,
//    score, dossier, screenshot, export. Wall-clock time is the wrong axis for
//    that timeline. Two runs of the same input that "took 4 minutes" and
//    "took 40 minutes" have identical logical durations, and a cooldown window
//    stitched to wall time would suppress an alert in one run and not the
//    other — the same input, two different outputs. Determinism is the whole
//    point of this codebase: a re-run must reproduce the previous board, the
//    previous alerts and the previous report byte for byte, so a reviewer can
//    diff two artifacts and trust the diff. Reading Date.now() here would
//    break that, and it would also make the alert stream untestable, since a
//    test can only assert on a clock it controls. So ticks are injected: the
//    module ships a frozen counter, callers advance it explicitly, and
//    cooldowns are measured in integral logical milliseconds of modelled time.
//
// 2. The operator-facing digest is plain text, not JSON.
//    The digest is read by humans in terminal output, CI logs and commit
//    messages. JSON earns its keep when a machine parses the payload; here the
//    parser is an eye scanning for the critical line. JSON would add quoting
//    and escaping noise to every message, and — worse — reordering keys would
//    churn the diff even when the alert set is unchanged. Plain text, sorted by
//    severity then name, produces a stable block that changes only when the
//    alerting picture actually changes. The machine-readable form is a
//    separate, explicitly ordered artifact: toJSONReport().
//
// Zero imports. Node 22 standard library only, no third-party packages, no IO.
// ---------------------------------------------------------------------------

/**
 * Comparators a {@link Threshold} may use to decide whether it fires.
 *
 * - `gt`  — fires when the observed value is strictly above the limit
 * - `gte` — fires when the observed value is at or above the limit
 * - `lt`  — fires when the observed value is strictly below the limit
 * - `lte` — fires when the observed value is at or below the limit
 * - `eq`  — fires only on an exact match; reserved for small integer counts
 *
 * Notes:
 * Boundaries are inclusive or exclusive exactly as spelled — there is no
 * normalisation step that could quietly widen a bound. `eq` is exact numeric
 * equality, so `NaN` never satisfies it and floats should not use it; the
 * threshold table only applies `eq` to integer count metrics.
 */
export type ThresholdComparator = 'gt' | 'gte' | 'lt' | 'lte' | 'eq';

/**
 * How loudly an alert should read once it fires.
 *
 * - `critical` — the artifact is wrong or unusable; block the run
 * - `warn`     — the artifact is usable but degraded; investigate before ship
 * - `info`     — a fact worth recording; no action implied
 *
 * Notes:
 * Severity is a property of the threshold, not of the observation, so the same
 * metric can carry several thresholds at different severities as long as each
 * uses its own metric key (see the naming convention on {@link Threshold}).
 * {@link digest} ranks these three values, and any unrecognised severity string
 * sorts after `info` rather than being promoted to the top.
 */
export type AlertSeverity = 'info' | 'warn' | 'critical';

/**
 * A single declarative alerting rule.
 *
 * Notes:
 * `name` is doing double duty by design: it is both the alert's identity in
 * dedupe and digest, and the exact key this threshold looks up in the metrics
 * record passed to {@link evaluateThresholds}. One metric key therefore carries
 * exactly one threshold. That restriction is what keeps the rule table honest —
 * if a metric needs a second, differently-severitied rule, it needs a second,
 * distinctly named metric, which forces the producer to measure it deliberately
 * instead of smuggling two rules behind one name.
 */
export interface Threshold {
  name: string;
  comparator: ThresholdComparator;
  limit: number;
  severity: AlertSeverity;
  message: string;
}

/**
 * The result of applying one {@link Threshold} to one metrics record.
 *
 * Notes:
 * An entry is produced for every threshold evaluated, fired or not, so callers
 * can chart "close to the line" behaviour without a second evaluation path.
 * `observed` is `NaN` when the metric was absent or non-finite; such an entry
 * never fires, because this module refuses to claim a breach it did not
 * measure. The unmeasured state is still visible: the message is prefixed with
 * {@link UNMEASURED_PREFIX} and {@link digest} counts it separately.
 */
export interface EvaluatedAlert {
  name: string;
  severity: string;
  fired: boolean;
  observed: number;
  limit: number;
  message: string;
}

/**
 * A read-only source of logical ticks.
 *
 * Notes:
 * The smallest possible interface on purpose: one method, no arguments. A
 * production caller can back it with a build-loop counter, a test can back it
 * with a literal, and neither needs to know about the other. Nothing in this
 * module will ever call a clock-like API on its own.
 */
export interface TickSource {
  read(): number;
}

/**
 * A tick source whose value the owner can move.
 *
 * Notes:
 * Only the code that created the source should hold this wider handle; the rest
 * of the build sees it as a plain {@link TickSource} once installed with
 * {@link useTickSource}. `advance` is relative (good for stepping through a
 * build) and `setTick` is absolute (good for jumping a fixture to a known
 * moment). Fractional input is truncated because cooldown arithmetic on
 * fractional ticks produces windows that are awkward to reason about.
 */
export interface MutableTickSource extends TickSource {
  advance(ticks: number): number;
  setTick(nextTick: number): number;
}

/**
 * One row of cooldown bookkeeping, exported for diagnostics.
 *
 * Notes:
 * `suppressedCount` is the interesting number in a postmortem: it distinguishes
 * "the condition never recurred" from "the condition recurred eleven times and
 * we showed the operator none of them". `lastObservedTick` moves on every
 * sighting, `lastEmittedTick` only on an emit.
 */
export interface CooldownLedgerEntry {
  name: string;
  lastEmittedTick: number;
  lastObservedTick: number;
  suppressedCount: number;
}

/**
 * The verdict block produced by {@link summariseRun}.
 *
 * Notes:
 * `survivalRate` is rows out over rows in, clamped to [0, 1]; `durationTicks`
 * is clamped at 0 so a clock that stepped backwards cannot produce negative
 * duration. `verdict` is derived from both numbers plus the alert count, never
 * from wall time, so the same run facts always grade the same way.
 */
export interface RunSummary {
  durationTicks: number;
  survivalRate: number;
  verdict: 'clean' | 'warn' | 'failed';
}

// ---------------------------------------------------------------------------
// Constants.
//
// Kept as exported consts rather than inline literals so a caller tuning the
// radar can see every knob in one place, and so the tests can assert against
// the same numbers the production path uses instead of duplicating them.
// ---------------------------------------------------------------------------

/**
 * Marker prefixed to the message of an alert whose metric was never measured.
 *
 * Notes:
 * Exported so downstream consumers (the dashboard banner, the CI step summary)
 * can recognise an unmeasured row without re-implementing the string. The
 * literal is deliberately ugly-looking: it should read as a defect in the run,
 * not as ordinary prose.
 */
export const UNMEASURED_PREFIX = 'unmeasured metric — ';

/**
 * Schema tag stamped into every {@link toJSONReport} envelope.
 *
 * Notes:
 * Bump the version suffix whenever a field is renamed or removed; a consumer
 * that finds an unfamiliar tag should refuse the report rather than guess at
 * the shape. Adding a new optional field is a non-breaking change and does not
 * require a bump.
 */
export const REPORT_SCHEMA = 'token-radar.telemetry-report/v1';

/** Logical tick at which a freshly created {@link createTickSource} starts. */
export const DEFAULT_START_TICK = 0;

/**
 * Default cooldown for {@link dedupeAlerts}, in logical milliseconds.
 *
 * Notes:
 * Five minutes of modelled time: long enough that a condition which stays true
 * across several pipeline stages reports once, short enough that a genuinely
 * recurring condition is not hidden for the rest of the run.
 */
export const DEFAULT_ALERT_COOLDOWN_TICKS = 300_000;

/**
 * Survival rate below which {@link summariseRun} returns `failed`.
 *
 * Notes:
 * Losing more than half the ingested rows means the artifact no longer
 * represents the candidate pool, whatever the reason recorded for each drop.
 */
export const SURVIVAL_FAILURE_FLOOR = 0.5;

/**
 * Survival rate below which {@link summariseRun} returns `warn`.
 *
 * Notes:
 * Some attrition is normal — dead tokens, duplicates, unscreened symbols — so
 * the warn line sits well below a healthy run's typical 0.9-plus.
 */
export const SURVIVAL_WARN_FLOOR = 0.8;

/**
 * Alert count at which {@link summariseRun} returns `warn`.
 *
 * Notes:
 * One; a run that fired nothing at all is the only run we are willing to call
 * clean without a human glance.
 */
export const ALERT_BUDGET_WARN = 1;

/**
 * Alert count at which {@link summariseRun} returns `failed`.
 *
 * Notes:
 * Six. Past that point the alert stream is no longer a set of independent
 * observations; it is a symptom of one systemic break, and the run should be
 * treated as failed rather than reviewed line by line.
 */
export const ALERT_BUDGET_FAILURE = 6;

// ---------------------------------------------------------------------------
// Tick plumbing.
// ---------------------------------------------------------------------------

let activeTickSource: TickSource = createTickSource(DEFAULT_START_TICK);

/** Truncating, finite-only coercion shared by every tick mutation. */
function normaliseTick(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) : DEFAULT_START_TICK;
}

/**
 * Order two strings by UTF-16 code unit.
 *
 * Notes:
 * Used instead of `String.prototype.localeCompare`, which is locale- and
 * ICU-dependent: the same two alert names can sort differently on two machines,
 * which would make the digest — and every diff of it — machine-specific.
 * Code-unit order is total, stable and identical everywhere Node 22 runs.
 */
function codeUnitCompare(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Create a mutable tick source, conventionally one per build.
 *
 * Notes:
 * The source is a closure over a single integer: no timers, no Date, no
 * scheduling. Nothing advances it unless the owner calls `advance` or
 * `setTick`, so a caller that forgets to advance gets a build frozen at one
 * instant — visibly wrong — rather than a slowly drifting, hard-to-notice
 * timeline. Non-finite start values fall back to {@link DEFAULT_START_TICK}.
 */
export function createTickSource(startTick: number = DEFAULT_START_TICK): MutableTickSource {
  let tick = normaliseTick(startTick);
  return {
    read(): number {
      return tick;
    },
    advance(ticks: number): number {
      tick = normaliseTick(tick + normaliseTick(ticks));
      return tick;
    },
    setTick(nextTick: number): number {
      tick = normaliseTick(nextTick);
      return tick;
    },
  };
}

/**
 * Install a tick source as the one this module reads from.
 *
 * Notes:
 * Returns the previously installed source so a caller can restore it in a
 * `finally` block — the pattern a test suite uses to scope a fixture clock to
 * one case without leaking it into the next. Installation is process-wide,
 * which is acceptable because a radar build is a single sequential job; if this
 * module is ever driven concurrently, the installed source is the one thing
 * that must be made explicit.
 */
export function useTickSource(source: TickSource): TickSource {
  const previous = activeTickSource;
  activeTickSource = source;
  return previous;
}

/**
 * Read the currently installed tick source's value.
 *
 * Notes:
 * Exposed so tests and dashboards can label an artifact with the logical
 * instant it was produced at without keeping their own reference to the source
 * they installed.
 */
export function readTick(): number {
  return activeTickSource.read();
}

/**
 * Advance the installed tick source by a relative number of ticks.
 *
 * Notes:
 * Convenience for the common case where the installed source is the mutable
 * counter this module created. Throwing on a read-only source is intentional:
 * silently doing nothing would stall the timeline, and silently substituting a
 * private counter would desynchronise cooldowns from the caller's idea of time.
 */
export function advanceTicks(ticks: number): number {
  const source = activeTickSource as Partial<MutableTickSource>;
  if (typeof source.advance !== 'function') {
    throw new Error('telemetry: installed tick source is read-only; advance it through its own handle');
  }
  return source.advance(ticks);
}

// ---------------------------------------------------------------------------
// Threshold table.
// ---------------------------------------------------------------------------

/**
 * The radar's default alerting rules.
 *
 * Notes:
 * Twelve rules over thirteen metrics, each name doubling as the metric key the
 * producer must emit (see {@link Threshold}). They cover the failure modes that
 * have actually cost us a submission: a board too thin to rank, a watchlist
 * that missed the pool, a thin screenshot trail, stub dossiers, zero scoring,
 * implausible valuations, a build that overran its CI budget, and a drop funnel
 * nobody can audit. A fresh array is returned on every call so a caller can
 * splice in local rules without mutating a shared default.
 */
export function defaultThresholds(): Threshold[] {
  return [
    {
      name: 'board.rows',
      comparator: 'lt',
      limit: 18,
      severity: 'critical',
      message: 'board carries fewer than 18 rows; percentile ranks stop being meaningful at this size',
    },
    {
      name: 'board.fillRatio',
      comparator: 'lt',
      limit: 0.6,
      severity: 'warn',
      message: 'under 60% of board slots were filled from the candidate pool',
    },
    {
      name: 'watchlist.coverage',
      comparator: 'lt',
      limit: 0.85,
      severity: 'critical',
      message: 'watchlist covers under 85% of board rows; the radar is blind to the remainder',
    },
    {
      name: 'watchlist.unresolved',
      comparator: 'gt',
      limit: 20,
      severity: 'warn',
      message: 'more than 20 watchlist symbols failed to resolve to an on-chain identity',
    },
    {
      name: 'screenshots.captured',
      comparator: 'lt',
      limit: 6,
      severity: 'warn',
      message: 'fewer than 6 screenshots captured; the submission trail will look thin',
    },
    {
      name: 'dossier.medianChars',
      comparator: 'lt',
      limit: 600,
      severity: 'warn',
      message: 'median dossier is under 600 characters; rows read as stubs rather than findings',
    },
    {
      name: 'dossier.shortDossiers',
      comparator: 'gt',
      limit: 4,
      severity: 'info',
      message: 'more than four rows carry a dossier below the readability floor',
    },
    {
      name: 'scores.zeroRows',
      comparator: 'gt',
      limit: 0,
      severity: 'info',
      message: 'at least one row scored exactly zero; confirm it is genuinely unscorable',
    },
    {
      name: 'scores.zeroShare',
      comparator: 'gt',
      limit: 0.25,
      severity: 'critical',
      message: 'a quarter of the board scored zero; the scoring pass is probably broken',
    },
    {
      name: 'valuation.medianImpliedUsd',
      comparator: 'lt',
      limit: 250_000,
      severity: 'warn',
      message: 'median implied value below $250k; the board skews toward micro-cap dust',
    },
    {
      name: 'build.durationTicks',
      comparator: 'gt',
      limit: 900_000,
      severity: 'warn',
      message: 'build exceeded 15 minutes of logical time; the CI budget is at risk',
    },
    {
      name: 'rows.dropRatio',
      comparator: 'gt',
      limit: 0.25,
      severity: 'warn',
      message: 'more than a quarter of ingested rows were dropped before scoring',
    },
    {
      name: 'rows.droppedUnattributed',
      comparator: 'gt',
      limit: 0,
      severity: 'critical',
      message: 'rows were dropped with no recorded reason; the funnel is not auditable',
    },
  ];
}

/**
 * The metric keys a threshold table expects, sorted and de-duplicated.
 *
 * Notes:
 * Lets the producer of a run cross-check its metrics record against the rule
 * table before evaluation, turning "we forgot to measure the drop ratio" into a
 * build-time complaint instead of an {@link UNMEASURED_PREFIX} line that nobody
 * reads. Sorted by code unit so the key list itself is diff-stable.
 */
export function thresholdMetricKeys(thresholds: Threshold[] = defaultThresholds()): string[] {
  const keys = new Set<string>();
  for (const threshold of thresholds) keys.add(threshold.name);
  return [...keys].sort(codeUnitCompare);
}

/**
 * A healthy run's metric readings, for fixtures and smoke tests.
 *
 * Notes:
 * Every value here satisfies every rule in {@link defaultThresholds}, so
 * evaluating this record must produce zero fired alerts; a test that asserts
 * exactly that catches an over-tightened limit the moment somebody tunes the
 * table. Values are round numbers chosen to sit comfortably inside each bound,
 * not at it, so the fixture does not double as a boundary test.
 */
export function healthyBaselineMetrics(): Record<string, number> {
  return {
    'board.rows': 240,
    'board.fillRatio': 0.92,
    'watchlist.coverage': 0.97,
    'watchlist.unresolved': 3,
    'screenshots.captured': 18,
    'dossier.medianChars': 1_450,
    'dossier.shortDossiers': 0,
    'scores.zeroRows': 0,
    'scores.zeroShare': 0,
    'valuation.medianImpliedUsd': 2_400_000,
    'build.durationTicks': 420_000,
    'rows.dropRatio': 0.06,
    'rows.droppedUnattributed': 0,
  };
}

// ---------------------------------------------------------------------------
// Evaluation.
// ---------------------------------------------------------------------------

/** Apply one comparator. Exhaustive over the union, with a never-guard. */
function applyComparator(comparator: ThresholdComparator, observed: number, limit: number): boolean {
  switch (comparator) {
    case 'gt':
      return observed > limit;
    case 'gte':
      return observed >= limit;
    case 'lt':
      return observed < limit;
    case 'lte':
      return observed <= limit;
    case 'eq':
      return observed === limit;
    default: {
      const unreachable: never = comparator;
      throw new Error(`telemetry: unsupported comparator ${String(unreachable)}`);
    }
  }
}

/** Evaluate a single threshold against a metrics record. */
function evaluateOne(threshold: Threshold, metrics: Record<string, number>): EvaluatedAlert {
  const raw = Object.prototype.hasOwnProperty.call(metrics, threshold.name)
    ? metrics[threshold.name]
    : undefined;
  const measured = typeof raw === 'number' && Number.isFinite(raw);

  if (!measured) {
    // An absent or non-finite reading is not evidence of a breach. Reporting it
    // as "fired" would let a broken collector masquerade as a healthy alarm;
    // reporting nothing at all would hide the gap. So the entry is emitted with
    // a NaN observation, marked with UNMEASURED_PREFIX, and counted as such by
    // digest().
    return {
      name: threshold.name,
      severity: threshold.severity,
      fired: false,
      observed: Number.NaN,
      limit: threshold.limit,
      message: `${UNMEASURED_PREFIX}${threshold.message}`,
    };
  }

  return {
    name: threshold.name,
    severity: threshold.severity,
    fired: applyComparator(threshold.comparator, raw, threshold.limit),
    observed: raw,
    limit: threshold.limit,
    message: threshold.message,
  };
}

/**
 * Evaluate a metrics record against a threshold table.
 *
 * Notes:
 * One result per threshold, in table order, so the output is deterministic and
 * a caller can zip results back against rules by index. Nothing is filtered:
 * non-firing entries carry the observed value and belong in a run chart, while
 * entries for metrics that were never measured carry `observed: NaN` and never
 * fire. The default table is rebuilt per call rather than cached at module
 * load, so a caller cannot corrupt shared state by mutating the array it got.
 */
export function evaluateThresholds(
  metrics: Record<string, number>,
  thresholds: Threshold[] = defaultThresholds(),
): EvaluatedAlert[] {
  return thresholds.map((threshold) => evaluateOne(threshold, metrics));
}

// ---------------------------------------------------------------------------
// Cooldown dedupe.
// ---------------------------------------------------------------------------

const cooldownLedger = new Map<string, CooldownLedgerEntry>();

/**
 * Suppress alerts that repeat inside a cooldown window of logical ticks.
 *
 * Notes:
 * Identity is the alert name alone. A condition that recurs with a fresh
 * message is the same condition reworded — most of our messages interpolate a
 * count — so keying on name-plus-message would let a changing number defeat the
 * cooldown entirely. `cooldownMs` is measured in ticks, where one tick is one
 * logical millisecond of the modelled build timeline (the parameter keeps its
 * millisecond name because callers express cooldowns that way). A non-positive
 * cooldown disables suppression. If the injected clock reports a tick earlier
 * than the ledger's last emit, the alert is emitted rather than suppressed:
 * when the timeline is confused, losing a real alert is worse than showing a
 * duplicate. Emitted alerts are copied, never aliased, so a caller mutating its
 * input array cannot corrupt the ledger. Call {@link resetCooldownLedger}
 * between runs.
 */
export function dedupeAlerts(
  alerts: Array<{ name: string; message: string }>,
  cooldownMs: number = DEFAULT_ALERT_COOLDOWN_TICKS,
): Array<{ name: string; message: string }> {
  const emitted: Array<{ name: string; message: string }> = [];

  if (!(cooldownMs > 0)) {
    // Suppression explicitly disabled: the caller wants every sighting, which
    // is the right mode when triaging a noisy run or building a fixture.
    for (const alert of alerts) emitted.push({ name: alert.name, message: alert.message });
    return emitted;
  }

  const now = normaliseTick(readTick());

  for (const alert of alerts) {
    const prior = cooldownLedger.get(alert.name);

    if (prior === undefined) {
      cooldownLedger.set(alert.name, {
        name: alert.name,
        lastEmittedTick: now,
        lastObservedTick: now,
        suppressedCount: 0,
      });
      emitted.push({ name: alert.name, message: alert.message });
      continue;
    }

    const elapsed = now - prior.lastEmittedTick;

    if (elapsed < 0) {
      // Non-monotonic clock. Fail open: surface the alert and re-anchor the
      // window at the clock's current idea of now.
      prior.lastEmittedTick = now;
      prior.lastObservedTick = now;
      emitted.push({ name: alert.name, message: alert.message });
      continue;
    }

    prior.lastObservedTick = now;

    if (elapsed < normaliseTick(cooldownMs)) {
      prior.suppressedCount += 1;
      continue;
    }

    prior.lastEmittedTick = now;
    emitted.push({ name: alert.name, message: alert.message });
  }

  return emitted;
}

/**
 * A deterministic snapshot of the cooldown ledger.
 *
 * Notes:
 * Sorted by name so the snapshot is diff-stable, and returned as fresh objects
 * so a caller cannot reach into the live ledger. This is the view a postmortem
 * wants: not just what was shown, but how much was held back and when the
 * condition was last actually seen.
 */
export function snapshotCooldownLedger(): CooldownLedgerEntry[] {
  const rows: CooldownLedgerEntry[] = [];
  for (const entry of cooldownLedger.values()) {
    rows.push({
      name: entry.name,
      lastEmittedTick: entry.lastEmittedTick,
      lastObservedTick: entry.lastObservedTick,
      suppressedCount: entry.suppressedCount,
    });
  }
  return rows.sort((left, right) => codeUnitCompare(left.name, right.name));
}

/**
 * Clear the cooldown ledger.
 *
 * Notes:
 * Run boundaries are explicit in this codebase — a radar build starts and ends,
 * it does not run forever — so the ledger is cleared by the caller rather than
 * expiring entries on a timer. Expiry would reintroduce exactly the wall-clock
 * dependency the tick injection exists to remove.
 */
export function resetCooldownLedger(): void {
  cooldownLedger.clear();
}

// ---------------------------------------------------------------------------
// Digest.
// ---------------------------------------------------------------------------

const SEVERITY_RANK: Readonly<Record<AlertSeverity, number>> = {
  critical: 0,
  warn: 1,
  info: 2,
};

/**
 * Rank used for severity strings this module does not recognise.
 *
 * Notes:
 * Deliberately worse than `info` (2). A caller that invents a severity — say
 * "notice" or "fatal" — must not be able to jump the queue ahead of a real
 * critical by accident, and must not vanish either; it lands at the bottom of
 * the digest where its unfamiliar label is visible.
 */
const UNKNOWN_SEVERITY_RANK = 3;

/** Rank any severity string, including ones this module never emits. */
function severityRank(severity: string): number {
  return Object.prototype.hasOwnProperty.call(SEVERITY_RANK, severity)
    ? SEVERITY_RANK[severity as AlertSeverity]
    : UNKNOWN_SEVERITY_RANK;
}

/**
 * Render an alert list as a plain-text digest, worst first.
 *
 * Notes:
 * Plain text rather than JSON because this string is read by a human in a
 * terminal, a CI log or a commit message, where JSON's quotes and escapes are
 * pure noise; the machine-readable counterpart is {@link toJSONReport}. Order
 * is severity, then name, then original index — the index tiebreak makes the
 * output total rather than merely stable, so two alerts with identical keys can
 * never swap places between runs. The digest carries no timestamp of its own:
 * a clock reading would change the text on every regeneration and defeat the
 * diff-stability this format exists for. The elapsed logic lives in the run
 * summary instead.
 */
export function digest(alerts: Array<{ name: string; severity: string; message: string }>): string {
  const indexed = alerts.map((alert, index) => ({ alert, index }));

  indexed.sort((left, right) => {
    const bySeverity = severityRank(left.alert.severity) - severityRank(right.alert.severity);
    if (bySeverity !== 0) return bySeverity;
    const byName = codeUnitCompare(left.alert.name, right.alert.name);
    if (byName !== 0) return byName;
    return left.index - right.index;
  });

  if (indexed.length === 0) {
    return ['token-radar telemetry digest', 'no alerts recorded for this run.'].join('\n');
  }

  const counts = { critical: 0, warn: 0, info: 0, other: 0 };
  let unmeasured = 0;

  const lines: string[] = [];
  for (const { alert } of indexed) {
    const rank = severityRank(alert.severity);
    if (rank === SEVERITY_RANK.critical) counts.critical += 1;
    else if (rank === SEVERITY_RANK.warn) counts.warn += 1;
    else if (rank === SEVERITY_RANK.info) counts.info += 1;
    else counts.other += 1;

    if (alert.message.startsWith(UNMEASURED_PREFIX)) unmeasured += 1;

    lines.push(`  [${alert.severity.toUpperCase()}] ${alert.name} — ${alert.message}`);
  }

  const tally = [
    `${indexed.length} alert(s)`,
    `${counts.critical} critical`,
    `${counts.warn} warn`,
    `${counts.info} info`,
  ];
  if (counts.other > 0) tally.push(`${counts.other} unrecognised severity`);

  const header = ['token-radar telemetry digest', `alerts: ${tally.join(' / ')}`];
  if (unmeasured > 0) header.push(`unmeasured: ${unmeasured} metric(s) never reported a value`);

  return header.concat(lines).join('\n');
}

// ---------------------------------------------------------------------------
// Run summary.
// ---------------------------------------------------------------------------

/**
 * Reduce a run's bookends and row counts to a verdict.
 *
 * Notes:
 * Deterministic in its inputs and nothing else. Duration is clamped at zero so
 * a clock that stepped backwards during a retry cannot produce a negative
 * duration to sort on. Survival is rows-out over rows-in, clamped to [0, 1]:
 * a pipeline that emits more rows than it ingested (fan-out, duplicated
 * exports) has not achieved better than perfect survival, it has a counting
 * bug, and pinning the rate at 1 keeps that bug from silently upgrading the
 * verdict. Zero ingested rows yields a rate of 0 and therefore a failed run —
 * a build that read nothing cannot claim to have succeeded. Alert volume is
 * folded into the verdict because a numerically healthy run that fired twelve
 * alerts is not a clean run, it is an unexamined one.
 */
export function summariseRun(input: {
  startedTick: number;
  endedTick: number;
  rowsIn: number;
  rowsOut: number;
  alerts: number;
}): RunSummary {
  const start = Number.isFinite(input.startedTick) ? Math.trunc(input.startedTick) : DEFAULT_START_TICK;
  const end = Number.isFinite(input.endedTick) ? Math.trunc(input.endedTick) : start;
  const durationTicks = Math.max(0, end - start);

  const rowsIn = Number.isFinite(input.rowsIn) ? Math.max(0, Math.trunc(input.rowsIn)) : 0;
  const rowsOut = Number.isFinite(input.rowsOut) ? Math.max(0, Math.trunc(input.rowsOut)) : 0;
  const survivalRate = rowsIn === 0 ? 0 : Math.min(1, rowsOut / rowsIn);

  const alerts = Number.isFinite(input.alerts) ? Math.max(0, Math.trunc(input.alerts)) : 0;

  let verdict: RunSummary['verdict'] = 'clean';
  if (survivalRate < SURVIVAL_FAILURE_FLOOR || alerts >= ALERT_BUDGET_FAILURE) {
    verdict = 'failed';
  } else if (survivalRate < SURVIVAL_WARN_FLOOR || alerts >= ALERT_BUDGET_WARN) {
    verdict = 'warn';
  }

  return { durationTicks, survivalRate, verdict };
}

// ---------------------------------------------------------------------------
// Report serialisation.
// ---------------------------------------------------------------------------

/**
 * Rewrite a value with every object key in sorted order.
 *
 * Notes:
 * Sorting by code unit, not by locale, so the report is byte-identical across
 * machines and Node builds. Object values that are `undefined` are dropped, and
 * functions and symbols degrade to `null`, mirroring what `JSON.stringify`
 * would do anyway — but doing it here means the ordering decision and the
 * drop decision live in one readable place. Numbers that JSON cannot represent
 * (NaN, ±Infinity) become `null`, and negative zero becomes `0`, so two runs
 * that differ only in a float's signedness do not produce different files.
 */
function canonicalise(value: unknown): unknown {
  if (value === null) return null;

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }

  if (typeof value === 'string' || typeof value === 'boolean') return value;

  if (Array.isArray(value)) return value.map((entry) => canonicalise(entry));

  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort(codeUnitCompare)) {
      const entry = source[key];
      if (entry === undefined) continue;
      ordered[key] = canonicalise(entry);
    }
    return ordered;
  }

  // Functions, symbols and undefined-at-the-top-level have no JSON form.
  return null;
}

/**
 * Serialise a run's telemetry as a stable JSON report.
 *
 * Notes:
 * The artifact meant for machines, the counterpart to {@link digest}. Every
 * object key is emitted in sorted order so reordering a literal in the source
 * cannot churn a committed report, and the only volatile field is
 * `emittedAtTick`, which is read from the injected clock — with a fixed tick
 * source, identical input produces an identical file down to the trailing
 * newline, which is what makes a diff between two runs meaningful. `alerts` and
 * `run` are typed `any` on purpose: this function is the serialisation
 * boundary, so it must accept whatever the pipeline hands it rather than force
 * callers to funnel heterogeneous payloads through a shared shape. A cyclic
 * payload throws from `JSON.stringify` instead of being silently truncated; a
 * loud failure is the correct outcome for telemetry that cannot be recorded.
 */
export function toJSONReport(input: {
  metrics: Record<string, number>;
  alerts: Array<any>;
  run: any;
}): string {
  const envelope = {
    schema: REPORT_SCHEMA,
    emittedAtTick: readTick(),
    metrics: input.metrics,
    alerts: input.alerts,
    run: input.run,
  };
  return `${JSON.stringify(canonicalise(envelope), null, 2)}\n`;
}
