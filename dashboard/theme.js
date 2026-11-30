// Token Radar 01 — Design tokens (mirror of app.css :root)
// Re-authored 2026-11-30: single source for JS-driven theming & screenshots.

export const tokens = {
  bg: "#0a0e17",
  bgElev: "#111827",
  panel: "#131b2b",
  border: "#1e293b",
  borderStrong: "#334155",
  text: "#e2e8f0",
  textDim: "#94a3b8",
  textMuted: "#64748b",
  emerald: "#10b981",
  blue: "#3b82f6",
  amber: "#f59e0b",
  red: "#ef4444",
  purple: "#a855f7",
  mono: '"JetBrains Mono","Fira Code",ui-monospace,SFMono-Regular,Menlo,monospace',
  radius: "6px",
  gap: "8px",
  headerH: "56px",
  htmlFontSize: "13px",
} as const;

export type TokenKey = keyof typeof tokens;

export function cssVar(key: TokenKey): string {
  const map: Record<TokenKey, string> = {
    bg: "--bg", bgElev: "--bg-elev", panel: "--panel",
    border: "--border", borderStrong: "--border-strong",
    text: "--text", textDim: "--text-dim", textMuted: "--text-muted",
    emerald: "--emerald", blue: "--blue", amber: "--amber", red: "--red", purple: "--purple",
    mono: "--mono", radius: "--radius", gap: "--gap", headerH: "--header-h", htmlFontSize: "--html-font-size",
  };
  return "var(" + map[key] + ")";
}

export function applyTokens(root: HTMLElement = document.documentElement): void {
  for (const [k, v] of Object.entries(tokens)) {
    const css = "--" + k.replace(/([A-Z])/g, "-$1").toLowerCase();
    root.style.setProperty(css, v);
  }
}

export const verdictClass = (v: "FARM" | "MARGINAL" | "SKIP"): "ok" | "warn" | "bad" =>
  v === "FARM" ? "ok" : v === "MARGINAL" ? "warn" : "bad";

export const chainPill = (chain: string): string =>
  `<span class="chain" style="background:var(--bg-elev);border:1px solid var(--border);color:var(--text-dim)">${chain}</span>`;
