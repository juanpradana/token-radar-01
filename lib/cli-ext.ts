// Token Radar 01 — Extended CLI surface.
// The competition gate only requires the default run, but a reviewer wants to
// be able to reproduce every claim in the dossier without writing code:
//   --validate  walk-forward backtest as JSON
//   --export    CSV / JSONL / LaTeX artifacts
//   --scenario  model constants for the dashboard simulator
//   --report    dossier-report.md and dossier-report.html
//   --allocate  basket plan for a given budget
// Returns true when it handled the process so main.ts can exit.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardRow, RadarData, Snapshot } from "./model.ts";
import { runBacktest, mergeBacktestIntoValidation } from "./backtest.ts";
import { boardToCSV, radarToCSV, boardToJSONL, radarToJSONL, boardToLatex, radarToLatex, snapshotSummaryToJSON } from "./export.ts";
import { writeReport, planSummary, DEFAULT_REPORT, type ReportConfig } from "./report.ts";
import { allocate, equalWeight, DEFAULT_SIZING } from "./positions.ts";
import { rankRadar, PROFILES, type Profile } from "./scoring.ts";
import { cohortTable, portfolioExpectedValue, hazardProfile } from "./hazard.ts";

export interface CliContext {
  board: BoardRow[];
  radar: RadarData;
  snapshot: Snapshot;
  outDir: string;
  argv: string[];
}

function flag(ctx: CliContext, name: string): boolean {
  return ctx.argv.includes("--" + name);
}

function arg(ctx: CliContext, name: string, fallback: string): string {
  const key = "--" + name;
  const i = ctx.argv.indexOf(key);
  if (i >= 0 && i + 1 < ctx.argv.length) return ctx.argv[i + 1];
  const inline = ctx.argv.find((a) => a.startsWith(key + "="));
  if (inline) return inline.slice(key.length + 1);
  return fallback;
}

function asProfile(v: string): Profile {
  return (PROFILES as string[]).includes(v) ? (v as Profile) : "composite";
}

export function runExtendedCli(ctx: CliContext): boolean {
  if (flag(ctx, "validate")) return emitValidation(ctx);
  if (flag(ctx, "export")) return emitExports(ctx);
  if (flag(ctx, "scenario")) return emitScenario(ctx);
  if (flag(ctx, "report")) return emitReport(ctx);
  if (flag(ctx, "allocate")) return emitAllocation(ctx);
  if (flag(ctx, "profiles")) return emitProfiles(ctx);
  return false;
}

function emitValidation(ctx: CliContext): boolean {
  const backtest = runBacktest(ctx.snapshot);
  const merged = mergeBacktestIntoValidation(ctx.radar.validation, backtest);
  const payload = {
    as_of: ctx.snapshot.as_of,
    floor_usd: ctx.snapshot.floor_usd,
    model_version: ctx.radar.model_version,
    backtest: {
      config: backtest.config,
      folds: backtest.folds.map((f) => ({
        train: f.trainProtocolCount,
        test: f.testProtocolCount,
        peer_multiple: f.peerMultiple,
        ols_r2: f.olsR2,
        spearman: f.spearmanRho,
        ndcg10: f.ndcgAt10,
        brier: f.brier.total,
      })),
      aggregate: backtest.aggregate,
    },
    odds: ctx.radar.validation.odds_brier,
    cohorts: cohortTable(ctx.radar.rows),
    validation: merged,
  };
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  return true;
}

function emitExports(ctx: CliContext): boolean {
  const fmt = arg(ctx, "format", "csv");
  mkdirSync(ctx.outDir, { recursive: true });
  const wrote: string[] = [];
  if (fmt === "csv" || fmt === "all") {
    writeFileSync(join(ctx.outDir, "board.csv"), boardToCSV(ctx.board));
    writeFileSync(join(ctx.outDir, "radar.csv"), radarToCSV(ctx.radar.rows));
    wrote.push("board.csv", "radar.csv");
  }
  if (fmt === "jsonl" || fmt === "all") {
    writeFileSync(join(ctx.outDir, "board.jsonl"), boardToJSONL(ctx.board));
    writeFileSync(join(ctx.outDir, "radar.jsonl"), radarToJSONL(ctx.radar.rows));
    wrote.push("board.jsonl", "radar.jsonl");
  }
  if (fmt === "latex" || fmt === "all") {
    writeFileSync(join(ctx.outDir, "board.tex"), boardToLatex(ctx.board));
    writeFileSync(join(ctx.outDir, "radar.tex"), radarToLatex(ctx.radar.rows));
    wrote.push("board.tex", "radar.tex");
  }
  writeFileSync(join(ctx.outDir, "snapshot-summary.json"), snapshotSummaryToJSON(ctx.snapshot));
  wrote.push("snapshot-summary.json");
  process.stdout.write("token-radar: exported " + wrote.join(", ") + " to " + ctx.outDir + "\n");
  return true;
}

function emitScenario(ctx: CliContext): boolean {
  const m = ctx.radar.model;
  const payload = {
    peerMultiple: m.peer_multiple,
    growthWeight: m.growth_weight,
    growthFloor: m.growth_floor,
    growthCap: m.growth_cap,
    maturityFloor: m.maturity_floor,
    maturityRange: m.maturity_range,
    maturityDays: m.maturity_days,
    unknownAgeDays: m.unknown_age_days,
    rows: ctx.radar.rows.length,
    horizonDays: 180,
  };
  process.stdout.write(JSON.stringify(payload) + "\n");
  return true;
}

function emitReport(ctx: CliContext): boolean {
  const cfg: ReportConfig = {
    profile: asProfile(arg(ctx, "profile", DEFAULT_REPORT.profile)),
    topN: Number(arg(ctx, "top", String(DEFAULT_REPORT.topN))) || DEFAULT_REPORT.topN,
    budgetUsd: Number(arg(ctx, "budget", String(DEFAULT_REPORT.budgetUsd))) || DEFAULT_REPORT.budgetUsd,
    horizonDays: Number(arg(ctx, "horizon", String(DEFAULT_REPORT.horizonDays))) || DEFAULT_REPORT.horizonDays,
  };
  const files = writeReport(ctx.board, ctx.radar, ctx.snapshot, ctx.radar.model, ctx.outDir, cfg);
  process.stdout.write("token-radar: wrote " + files.markdown + " and " + files.html + "\n");
  return true;
}

function emitAllocation(ctx: CliContext): boolean {
  const budget = Number(arg(ctx, "budget", "1000")) || 1000;
  const horizon = Number(arg(ctx, "horizon", "180")) || 180;
  const plan = allocate(ctx.radar.rows, budget, { ...DEFAULT_SIZING, horizonDays: horizon });
  const naive = equalWeight(ctx.radar.rows, budget, { ...DEFAULT_SIZING, horizonDays: horizon });
  const payload = {
    budget_usd: budget,
    horizon_days: horizon,
    ev_greedy_usd: portfolioExpectedValue(ctx.radar.rows, DEFAULT_SIZING.dropShare, horizon),
    greedy: plan,
    equal_weight: naive,
    summary: planSummary(plan),
  };
  if (flag(ctx, "json")) {
    process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  } else {
    process.stdout.write(planSummary(plan) + "\n");
    for (const a of plan.allocations) {
      process.stdout.write("  " + a.rank + ". " + a.name + " — $" + a.allocationUsd
        + " (" + a.pctOfBudget.toFixed(1) + "%), gas $" + a.gasCostUsd
        + ", net EV $" + a.netEvUsd + "\n");
    }
  }
  return true;
}

function emitProfiles(ctx: CliContext): boolean {
  const out: Record<string, Array<{ rank: number; name: string; score: number; verdict: string }>> = {};
  for (const p of PROFILES) {
    out[p] = rankRadar(ctx.radar.rows, p).slice(0, 10).map((s, i) => ({
      rank: i + 1,
      name: s.row.name,
      score: Math.round(s.score * 10000) / 10000,
      verdict: s.row.verdict,
    }));
  }
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  return true;
}

/** Snapshot-level hazard summary used by the dossier narrative. */
export function timingSummary(rows: RadarData["rows"]): Array<{ name: string; cohort: string; medianDays: number }> {
  return rows.slice(0, 12).map((r) => {
    const h = hazardProfile(r);
    return { name: h.protocol, cohort: h.cohort, medianDays: h.medianLaunchDays };
  });
}
