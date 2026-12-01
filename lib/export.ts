// Token Radar 01 — Export Utilities (CSV, JSONL, LaTeX)
// Zero deps, pure TypeScript. Produces portable artifacts for the dossier.

import type { BoardRow, RadarRow, Snapshot } from "./model.ts";

export function toCSV(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    return s.includes(",") || s.includes('"') || s.includes("\n") ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const headerLine = headers.join(",");
  const body = rows.map((r) => headers.map((h) => esc(r[h])).join(",")).join("\n");
  return headerLine + "\n" + body;
}

export function boardToCSV(board: BoardRow[]): string {
  return toCSV(
    board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category ?? "",
      chains: r.chains.join("|"),
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d ?? "",
      mcap_usd: r.mcap_usd ?? "",
      listed_at: r.listed_at ?? "",
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      growth_pct: r.model.growth_pct,
      growth_multiplier: r.model.growth_multiplier,
      patience_multiplier: r.model.patience_multiplier,
      breadth_multiplier: r.model.breadth_multiplier,
      age_days: r.age_days ?? "",
      farm_steps: r.farm_steps.join(" || "),
    }))
  );
}

export function radarToCSV(radar: RadarRow[]): string {
  return toCSV(
    radar.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category ?? "",
      chains: r.chains.join("|"),
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d ?? "",
      mcap_usd: r.mcap_usd ?? "",
      age_days: r.age_days ?? "",
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      growth_multiplier: r.growth_multiplier,
      patience_multiplier: r.patience_multiplier,
      breadth_multiplier: r.breadth_multiplier,
      token_odds: r.token_odds,
      token_odds_cohort: r.token_odds_cohort,
      annual_hazard: r.annual_hazard,
      est_wallets: r.est_wallets,
      expected_drop_usd: r.expected_drop_usd,
      total_farm_gas_usd: r.total_farm_gas_usd,
      farm_hours: r.farm_hours,
      net_hourly_yield_usd: r.net_hourly_yield_usd,
      verdict: r.verdict,
      is_watchlist: r.is_watchlist,
      farm_steps: r.farm_steps.map((s) => s.text).join(" || "),
    }))
  );
}

export function toJSONL(rows: Record<string, unknown>[]): string {
  return rows.map((r) => JSON.stringify(r)).join("\n");
}

export function boardToJSONL(board: BoardRow[]): string {
  return toJSONL(board.map((r) => ({ ...r, farm_steps: r.farm_steps.join(" || ") })));
}

export function radarToJSONL(radar: RadarRow[]): string {
  return toJSONL(radar.map((r) => ({ ...r, farm_steps: r.farm_steps.map((s) => s.text).join(" || ") })));
}

function escLatex(s: string): string {
  return s
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/&/g, "\\&")
    .replace(/%/g, "\\%")
    .replace(/\$/g, "\\$")
    .replace(/#/g, "\\#")
    .replace(/_/g, "\\_")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}");
}

export function boardToLatex(board: BoardRow[], maxRows = 50): string {
  const cols = [
    "Rank",
    "Protocol",
    "Category",
    "Chains",
    "TVL ($M)",
    "Impl. Value ($M)",
    "Low ($M)",
    "High ($M)",
    "Verdict",
  ];
  const header = cols.map((c) => `\\textbf{${c}}`).join(" & ") + " \\\\ \\hline";
  const rows = board.slice(0, maxRows).map((r) => [
    r.rank,
    escLatex(r.name),
    escLatex(r.category ?? "-"),
    escLatex(r.chains.join(", ")),
    (r.tvl_usd / 1e6).toFixed(2),
    (r.implied_value_usd / 1e6).toFixed(2),
    (r.implied_low_usd / 1e6).toFixed(2),
    (r.implied_high_usd / 1e6).toFixed(2),
    r.farm_steps[r.farm_steps.length - 1]?.includes("FARM") ? "FARM" : "SKIP",
  ].join(" & ") + " \\\\");
  return (
    "\\begin{tabular}{rlclccccc}\n" +
    header + "\n" +
    rows.join("\n") + "\n" +
    "\\end{tabular}"
  );
}

export function radarToLatex(radar: RadarRow[], maxRows = 50): string {
  const cols = [
    "Rank",
    "Protocol",
    "Cat.",
    "TVL ($M)",
    "Impl. Val. ($M)",
    "Odds 24h",
    "Cohort",
    "Net $/hr",
    "Verdict",
  ];
  const header = cols.map((c) => `\\textbf{${c}}`).join(" & ") + " \\\\ \\hline";
  const rows = radar.slice(0, maxRows).map((r) => [
    r.rank,
    escLatex(r.name),
    escLatex(r.category?.slice(0, 12) ?? "-"),
    (r.tvl_usd / 1e6).toFixed(2),
    (r.implied_value_usd / 1e6).toFixed(2),
    (r.token_odds * 100).toFixed(1) + "\\%",
    escLatex(r.token_odds_cohort),
    r.net_hourly_yield_usd.toFixed(2),
    r.verdict,
  ].join(" & ") + " \\\\");
  return (
    "\\begin{tabular}{rlclccccc}\n" +
    header + "\n" +
    rows.join("\n") + "\n" +
    "\\end{tabular}"
  );
}

export function snapshotSummaryToJSON(snapshot: Snapshot): string {
  const cats = new Map<string, number>();
  for (const p of snapshot.protocols) {
    const c = p.category ?? "Unknown";
    cats.set(c, (cats.get(c) ?? 0) + 1);
  }
  return JSON.stringify(
    {
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      total_protocols: snapshot.protocols.length,
      watchlist_size: snapshot.watchlist.length,
      categories: Object.fromEntries(cats),
      chains: [...new Set(snapshot.protocols.flatMap((p) => p.chains))].sort(),
    },
    null,
    2
  );
}
