// Token Radar 01 — Dossier report generator (Markdown + standalone HTML).
// The competition asks for a narrative dossier; keeping the prose next to the
// numbers means the report can never drift from the snapshot it describes.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardRow, ModelConstants, RadarData, Snapshot } from "./model.ts";
import { rankRadar, type Profile } from "./scoring.ts";
import { allocate, DEFAULT_SIZING, type PortfolioPlan } from "./positions.ts";
import { hazardProfile, portfolioExpectedValue, cohortTable } from "./hazard.ts";

export interface ReportConfig {
  profile: Profile;
  topN: number;
  budgetUsd: number;
  horizonDays: number;
}

export const DEFAULT_REPORT: ReportConfig = {
  profile: "composite",
  topN: 25,
  budgetUsd: 1000,
  horizonDays: 180,
};

export function money(v: number): string {
  if (!Number.isFinite(v)) return "n/a";
  const a = Math.abs(v);
  if (a >= 1e12) return (v / 1e12).toFixed(2) + "T";
  if (a >= 1e9) return (v / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return (v / 1e3).toFixed(1) + "k";
  return v.toFixed(a < 10 ? 2 : 0);
}

export function usd(v: number): string {
  return "$" + money(v);
}

export function pct(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "n/a";
  return (v * 100).toFixed(digits) + "%";
}

export function signedPct(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "n/a";
  return (v >= 0 ? "+" : "") + v.toFixed(digits) + "%";
}

function table(headers: string[], rows: string[][]): string {
  const out: string[] = [];
  out.push("| " + headers.join(" | ") + " |");
  out.push("|" + headers.map(() => "---").join("|") + "|");
  for (const r of rows) out.push("| " + r.join(" | ") + " |");
  return out.join("\n");
}

export function buildMarkdown(
  board: BoardRow[],
  radar: RadarData,
  snapshot: Snapshot,
  model: ModelConstants,
  cfg: ReportConfig = DEFAULT_REPORT
): string {
  const ranked = rankRadar(radar.rows, cfg.profile);
  const top = ranked.slice(0, cfg.topN);
  const plan = allocate(radar.rows, cfg.budgetUsd, { ...DEFAULT_SIZING, horizonDays: cfg.horizonDays });
  const ev = portfolioExpectedValue(radar.rows, DEFAULT_SIZING.dropShare, cfg.horizonDays);
  const counts = countVerdicts(radar.rows);

  const parts: string[] = [];
  parts.push("# Token Radar 01 — Dossier");
  parts.push("");
  parts.push("Snapshot `" + snapshot.as_of + "` · model `" + radar.model_version + "` · floor " + usd(snapshot.floor_usd));
  parts.push("");
  parts.push("## Executive summary");
  parts.push("");
  parts.push("The radar screens " + board.length + " pre-token protocols above the " + usd(snapshot.floor_usd) + " TVL floor and prices what their token would be worth if it launched today.");
  parts.push("Of those, " + counts.farm + " clear the farm hurdle, " + counts.marginal + " sit on the fence, and " + counts.skip + " are skipped on cost or value.");
  parts.push("A " + usd(cfg.budgetUsd) + " basket held for " + cfg.horizonDays + " days has an expected drop value of " + usd(ev) + " before gas.");
  parts.push("");
  parts.push("## Top " + cfg.topN + " by " + cfg.profile);
  parts.push("");
  parts.push(table(
    ["#", "Protocol", "Category", "TVL", "Implied", "Odds 24h", "Net $/h", "Verdict"],
    top.map((s, i) => [
      String(i + 1),
      s.row.name,
      s.row.category ?? "-",
      usd(s.row.tvl_usd),
      usd(s.row.implied_value_usd),
      pct(s.row.token_odds),
      usd(s.row.net_hourly_yield_usd),
      s.row.verdict,
    ])
  ));
  parts.push("");
  parts.push("## Allocation — " + usd(cfg.budgetUsd));
  parts.push("");
  parts.push(table(
    ["#", "Protocol", "Size", "% budget", "Gas", "Net EV"],
    plan.allocations.map((a) => [
      String(a.rank),
      a.name,
      usd(a.allocationUsd),
      a.pctOfBudget.toFixed(1) + "%",
      usd(a.gasCostUsd),
      usd(a.netEvUsd),
    ])
  ));
  parts.push("");
  parts.push("Allocated " + usd(plan.allocatedUsd) + " across " + plan.allocations.length + " positions, gas " + usd(plan.gasUsd) + " (" + pct(plan.gasShare) + " of capital), net EV " + usd(plan.netEvUsd) + ".");
  parts.push("");
  parts.push("## Launch timing");
  parts.push("");
  const profiles = radar.rows.slice(0, 8).map((r) => hazardProfile(r));
  parts.push(table(
    ["Protocol", "Cohort", "Annual hazard", "Median days", "P90 days"],
    profiles.map((p) => [
      p.protocol,
      p.cohort,
      pct(p.annualHazard),
      p.medianLaunchDays < 0 ? "beyond horizon" : String(p.medianLaunchDays),
      p.p90LaunchDays < 0 ? "beyond horizon" : String(p.p90LaunchDays),
    ])
  ));
  parts.push("");
  parts.push("## Cohort calibration");
  parts.push("");
  parts.push(table(
    ["Cohort", "Names", "Mean hazard"],
    cohortTable(radar.rows).map((c) => [c.cohort, String(c.n), pct(c.meanHazard)])
  ));
  parts.push("");
  parts.push("## Model");
  parts.push("");
  parts.push("- Implied value = TVL x peer multiple x growth x patience x breadth.");
  parts.push("- Peer multiple from " + radar.validation.n_priced_peers + " priced comps; OLS slope " + model.ols_slope.toFixed(4) + ", intercept " + model.ols_intercept.toFixed(4) + ", R2 " + model.ols_r2.toFixed(4) + ".");
  parts.push("- Growth: tanh of capped 7d change, weight " + model.growth_weight + ", cap " + model.growth_cap + "%.");
  parts.push("- Patience: " + model.maturity_floor + " to " + (model.maturity_floor + model.maturity_range) + " over " + model.maturity_days + " days.");
  parts.push("- Breadth: 1 + 0.12 x ln(chains + 1).");
  parts.push("- Walk-forward Brier " + radar.validation.odds_brier.brier_walkforward.toFixed(4) + " vs base " + radar.validation.odds_brier.brier_base_walkforward.toFixed(4) + ".");
  parts.push("");
  parts.push("## Method limits");
  parts.push("");
  parts.push("- Peer multiples come from listed comparables; a cycle re-rate moves every implied value together.");
  parts.push("- Cohort hazards are pooled, not protocol-specific, so a single announcement can invalidate one row.");
  parts.push("- Gas estimates assume calm mainnet conditions; a congestion spike can triple them.");
  parts.push("");
  return parts.join("\n");
}

export function buildHtml(
  board: BoardRow[],
  radar: RadarData,
  snapshot: Snapshot,
  model: ModelConstants,
  cfg: ReportConfig = DEFAULT_REPORT
): string {
  const md = buildMarkdown(board, radar, snapshot, model, cfg);
  const body = mdToHtml(md);
  return "<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">"
    + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
    + "<title>Token Radar 01 Dossier</title>"
    + "<style>"
    + "body{font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;max-width:960px;margin:0 auto;padding:32px 20px;color:#111}"
    + "h1{font-size:28px;margin:0 0 4px}h2{font-size:19px;margin:32px 0 10px;border-bottom:1px solid #e5e5e5;padding-bottom:6px}"
    + "table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0 16px}"
    + "th,td{border-bottom:1px solid #eee;padding:6px 8px;text-align:left}th{background:#fafafa;font-weight:600}"
    + "code{background:#f4f4f4;padding:1px 5px;border-radius:3px;font-size:13px}"
    + "ul{margin:6px 0 16px 20px}li{margin:3px 0}"
    + "</style></head><body>" + body + "</body></html>";
}

export function mdToHtml(md: string): string {
  const lines = md.split("\n");
  const out: string[] = [];
  let inTable = false;
  let inList = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("|")) {
      if (!inTable) {
        out.push("<table>");
        inTable = true;
      }
      if (/^\|[\s-]+\|/.test(line.replace(/---/g, "---"))) {
        if (/^\|(\s*-{3}\s*\|)+$/.test(line.replace(/ /g, ""))) continue;
      }
      const cells = line.split("|").slice(1, -1).map((c) => c.trim());
      if (cells.every((c) => /^-{3}$/.test(c))) continue;
      const tag = out.length > 0 && out[out.length - 1] === "<table>" ? "th" : "td";
      out.push("<tr>" + cells.map((c) => "<" + tag + ">" + inline(c) + "</" + tag + ">").join("") + "</tr>");
      continue;
    }
    if (inTable) {
      out.push("</table>");
      inTable = false;
    }
    if (line.startsWith("- ")) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push("<li>" + inline(line.slice(2)) + "</li>");
      continue;
    }
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    if (line.startsWith("### ")) out.push("<h3>" + inline(line.slice(4)) + "</h3>");
    else if (line.startsWith("## ")) out.push("<h2>" + inline(line.slice(3)) + "</h2>");
    else if (line.startsWith("# ")) out.push("<h1>" + inline(line.slice(2)) + "</h1>");
    else if (line.trim() === "") out.push("");
    else out.push("<p>" + inline(line) + "</p>");
  }
  if (inTable) out.push("</table>");
  if (inList) out.push("</ul>");
  return out.join("\n");
}

function inline(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

export function writeReport(
  board: BoardRow[],
  radar: RadarData,
  snapshot: Snapshot,
  model: ModelConstants,
  outDir: string,
  cfg: ReportConfig = DEFAULT_REPORT
): { markdown: string; html: string } {
  mkdirSync(outDir, { recursive: true });
  const mdPath = join(outDir, "dossier-report.md");
  const htmlPath = join(outDir, "dossier-report.html");
  writeFileSync(mdPath, buildMarkdown(board, radar, snapshot, model, cfg), "utf8");
  writeFileSync(htmlPath, buildHtml(board, radar, snapshot, model, cfg), "utf8");
  return { markdown: mdPath, html: htmlPath };
}

export function countVerdicts(rows: RadarData["rows"]): { farm: number; marginal: number; skip: number } {
  let farm = 0;
  let marginal = 0;
  let skip = 0;
  for (const r of rows) {
    if (r.verdict === "FARM") farm += 1;
    else if (r.verdict === "MARGINAL") marginal += 1;
    else skip += 1;
  }
  return { farm, marginal, skip };
}

export function planSummary(plan: PortfolioPlan): string {
  return "allocated " + usd(plan.allocatedUsd) + " / " + usd(plan.budgetUsd)
    + " across " + plan.allocations.length + " names, gas " + usd(plan.gasUsd)
    + " (" + pct(plan.gasShare) + "), net EV " + usd(plan.netEvUsd)
    + ", unallocated " + usd(plan.unallocatedUsd) + ", dropped " + plan.dropped + ".";
}
