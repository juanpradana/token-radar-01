// Token Radar v2.4 — Institutional Quant Terminal Dashboard
// Browser-native ES5-compatible JS (no TypeScript syntax), single IIFE, zero deps.
// Input: window.RADAR (async-free global injected by ../data.js before this file).
// Renders: meta strip, integrity badges, KPI grid, methodology, filters, board
// table with inline farm plans, live comparables, age-cohort odds, scenario card,
// validation panel, detail drawer, toast. Keyboard: f / Escape / "/".

(() => {
  "use strict";

  const RADAR = window.RADAR;
  if (!RADAR) {
    console.error("token-radar: window.RADAR missing — data.js failed to load");
    return;
  }

  const $ = (sel, ctx) => (ctx || document).querySelector(sel);
  const $$ = (sel, ctx) => Array.prototype.slice.call((ctx || document).querySelectorAll(sel));
  const el = (tag, cls) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; };
  const CH = () => window.RadarCharts;

  // ---------- formatting helpers ----------
  function fmt(n) {
    const v = Number(n);
    if (!isFinite(v)) return "—";
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (a >= 1e3) return (v / 1e3).toFixed(1) + "K";
    return String(Math.round(v));
  }
  function usd(n) { return "$" + fmt(n); }
  function pct(n) {
    if (n === null || n === undefined || !isFinite(Number(n))) return "—";
    const v = Number(n);
    return (v >= 0 ? "+" : "") + v.toFixed(2) + "%";
  }
  function f4(n) { return (Number(n) || 0).toFixed(4); }
  function f2(n) { return (Number(n) || 0).toFixed(2); }
  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function cls(txt, kind) { return '<span class="badge ' + kind + '">' + esc(txt) + "</span>"; }
  function chainsHtml(list) {
    if (!list || !list.length) return '<span class="dim">—</span>';
    return list.map((c) => '<span class="chain">' + esc(c) + "</span>").join("");
  }
  function verdictHtml(v) {
    const map = {
      FARM: ["ok", "#4bd49a"],
      MARGINAL: ["warn", "#f3bb5b"],
      SKIP: ["bad", "#f27683"]
    };
    const m = map[v] || map.SKIP;
    return '<span class="verdict-badge ' + m[0] + '"><span class="verdict-dot" style="background:' + m[1] + '"></span>' + esc(v) + "</span>";
  }
  function farmStepsHtml(steps) {
    return (steps || []).map((s, i) =>
      '<div class="farm-step"><span class="step-num">' + (i + 1) + '.</span>' +
      '<span class="step-text">' + esc(s.text) + '</span>' +
      '<span class="step-meta">' + esc(s.cost) + " • " + esc(s.time) + "</span></div>"
    ).join("");
  }

  const V = RADAR.validation || {};
  const M = RADAR.model || {};
  const L = V.ledger || {};
  const B = V.odds_brier || {};
  const C = V.coverage || {};
  const S = V.scenario || {};
  const OLS = V.ols || {};
  const MISS = V.miss_multiplicative || {};

  // ---------- 1. meta strip: model constants, one declaration each ----------
  const metaStrip = $("#meta-strip");
  if (metaStrip) {
    const cells = [
      ["Snapshot", RADAR.as_of],
      ["Source", RADAR.source],
      ["Model", RADAR.model_version],
      ["Floor TVL", usd(RADAR.floor_usd)],
      ["Peer multiple", f4(M.peer_multiple)],
      ["Growth weight", f2(M.growth_weight)],
      ["Growth band", (M.growth_floor || 0) + "% … +" + (M.growth_cap || 0) + "%"],
      ["Patience", f2(M.maturity_floor) + " → " + f2((M.maturity_floor || 0) + (M.maturity_range || 0))],
      ["Maturity days", String(M.maturity_days)],
      ["Unknown age", String(M.unknown_age_days) + " d"],
      ["OLS slope", f4(M.ols_slope)],
      ["OLS intercept", f4(M.ols_intercept)],
      ["OLS R²", f4(M.ols_r2)],
      ["Board rows", String(RADAR.board_size)],
      ["Checksum", L.sha256_checksum || "—"]
    ];
    metaStrip.innerHTML = cells.map((c) =>
      '<div class="meta-cell"><span class="meta-k">' + esc(c[0]) + '</span><span class="meta-v mono">' + esc(c[1]) + "</span></div>"
    ).join("");
  }

  // ---------- 2. integrity badges ----------
  const ib = $("#integrity-badges");
  if (ib) {
    ib.innerHTML = [
      cls("peers " + (V.n_priced_peers || 0), "ok"),
      cls("tokens " + (V.n_with_token_record || 0), "ok"),
      cls("pre-token " + (V.n_no_token || 0), "ok"),
      cls("R² " + f4(OLS.r2), "ok"),
      cls("Brier " + f4(B.brier_walkforward), "ok"),
      cls("cover " + (100 * (C.p25_p75_wf || 0)).toFixed(1) + "%", "ok"),
      cls("floors " + (V.n_protocols || 0), "dim")
    ].join("");
  }

  // ---------- 3. KPI grid ----------
  const kpi = $("#kpi-grid");
  if (kpi) {
    const cards = [
      ["Watchlist", RADAR.watchlist_size, "protocols on the curated watchlist"],
      ["Board rows", RADAR.board_size, "ranked rows on the board"],
      ["Early candidates", RADAR.early_size, "pre-token protocols under the floor"],
      ["Live comparables", RADAR.live_size, "traded protocols used as comps"],
      ["Implied watchlist", usd(L.total_implied_watchlist_usd), "sum of implied value"],
      ["Median multiple", f4(OLS.flat_median_multiple), "flat median mcap/TVL"],
      ["Walk-forward Brier", f4(B.brier_walkforward), "vs base " + f4(B.brier_base_walkforward)],
      ["Coverage P25-P75", (100 * (C.p25_p75_wf || 0)).toFixed(1) + "%", "walk-forward coverage"],
      ["Model miss WF", f4(MISS.model_walkforward), "vs flat " + f4(MISS.flat_walkforward)],
      ["Accuracy WF", (100 * (B.accuracy_walkforward || 0)).toFixed(1) + "%", "cohort classifier"],
      ["Checksum", (L.sha256_checksum || "—").slice(0, 16), "ledger fingerprint"],
      ["Watchlist mcap", usd(L.total_implied_watchlist_usd), "aggregate implied"]
    ];
    kpi.innerHTML = cards.map((c) =>
      '<div class="kpi-card" title="' + esc(c[2]) + '"><div class="kpi-label">' + esc(c[0]) +
      '</div><div class="kpi-value">' + esc(c[1]) + "</div></div>"
    ).join("");
  }

  // ---------- 4. methodology ----------
  const meth = $("#methodology-content");
  if (meth) {
    const notes = [
      ["Peer multiple", "Median mcap/TVL across " + (V.n_priced_peers || 128) + " priced comparables above the floor. Median chosen for outlier resistance."],
      ["Growth multiplier", "1 + " + f2(M.growth_weight) + "·tanh(7d change). Clamp " + (M.growth_floor || -60) + "% to +" + (M.growth_cap || 120) + "% keeps momentum bounded."],
      ["Patience multiplier", "Linear ramp " + f2(M.maturity_floor) + " → " + f2((M.maturity_floor || 0) + (M.maturity_range || 0)) + " across " + (M.maturity_days || 1095) + " days; unknown age defaults to " + (M.unknown_age_days || 365) + " days."],
      ["Breadth multiplier", "1 + 0.12·ln(1 + chains). Rewards multi-chain distribution over single-chain depth."],
      ["Confidence band", "Residual quartiles of the OLS log-log fit: 0.314× / ×4.178 around the point estimate."],
      ["Launch odds", "Age-cohort hazard → 24-month probability; walk-forward Brier " + f4(B.brier_walkforward) + " against base " + f4(B.brier_base_walkforward) + "."],
      ["Net yield", "Expected drop × odds × qualify probability, minus gas, divided by total farm hours."],
      ["Verdict", "FARM at ≥ $10/hr, MARGINAL at ≥ $2/hr, otherwise SKIP. Gas, pool share and wallet count are explicit."]
    ];
    meth.innerHTML = '<div class="meth-grid">' +
      notes.map((n) => '<div class="meth-card"><h4>' + esc(n[0]) + "</h4><p>" + esc(n[1]) + "</p></div>").join("") +
      "</div>";
  }

  // ---------- 5. controls ----------
  const COLUMNS = [
    ["rank", "Rank"], ["name", "Protocol"], ["cat", "Cat"], ["chains", "Chains"],
    ["tvl", "TVL"], ["chg", "7d"], ["mcap", "Mcap"], ["implied", "Implied"],
    ["band", "Band"], ["odds", "Odds"], ["cohort", "Cohort"], ["net", "Net/hr"],
    ["verdict", "Verdict"]
  ];
  const state = { visible: {}, verdict: "", watch: "", search: "", sort: "rank" };
  COLUMNS.forEach((c) => { state.visible[c[0]] = true; });

  function applyFilters() {
    let rows = RADAR.rows.slice();
    if (state.verdict) rows = rows.filter((r) => r.verdict === state.verdict);
    if (state.watch) rows = rows.filter((r) => String(r.is_watchlist) === state.watch);
    if (state.search) {
      const q = state.search;
      rows = rows.filter((r) =>
        String(r.name).toLowerCase().indexOf(q) >= 0 ||
        String(r.slug).toLowerCase().indexOf(q) >= 0 ||
        String(r.category || "").toLowerCase().indexOf(q) >= 0 ||
        (r.chains || []).some((c) => c.toLowerCase().indexOf(q) >= 0));
    }
    const cmp = {
      rank: (a, b) => a.rank - b.rank,
      "implied-desc": (a, b) => b.implied_value_usd - a.implied_value_usd,
      "implied-asc": (a, b) => a.implied_value_usd - b.implied_value_usd,
      "odds-desc": (a, b) => b.token_odds - a.token_odds,
      "net-desc": (a, b) => b.net_hourly_yield_usd - a.net_hourly_yield_usd
    }[state.sort] || ((a, b) => a.rank - b.rank);
    rows.sort(cmp);
    renderBoard(rows);
    toast("Showing " + rows.length + " of " + RADAR.rows.length + " protocols");
    return rows;
  }

  const ctl = $("#controls");
  if (ctl) {
    ctl.innerHTML =
      '<div class="control-row">' +
        '<div class="ctl-group"><label for="filter-verdict">Verdict</label>' +
          '<select id="filter-verdict"><option value="">All</option><option value="FARM">FARM</option>' +
          '<option value="MARGINAL">MARGINAL</option><option value="SKIP">SKIP</option></select></div>' +
        '<div class="ctl-group"><label for="filter-watchlist">Watchlist</label>' +
          '<select id="filter-watchlist"><option value="">All</option><option value="true">Watchlist</option>' +
          '<option value="false">Discovered</option></select></div>' +
        '<div class="ctl-group"><label for="filter-search">Search</label>' +
          '<input id="filter-search" type="search" placeholder="name, slug, chain, category"></div>' +
        '<div class="ctl-group"><label for="sort-by">Sort</label>' +
          '<select id="sort-by"><option value="rank">Board rank</option>' +
          '<option value="implied-desc">Implied value ↓</option><option value="implied-asc">Implied value ↑</option>' +
          '<option value="odds-desc">Launch odds ↓</option><option value="net-desc">Net $/hour ↓</option></select></div>' +
        '<div class="ctl-group"><label>Columns</label><div id="col-toggle" class="col-toggle">' +
          COLUMNS.map((c) => '<label><input type="checkbox" checked data-col="' + c[0] + '"> ' + esc(c[1]) + "</label>").join("") +
        "</div></div>" +
      "</div>";

    $("#filter-verdict").addEventListener("change", (e) => { state.verdict = e.target.value; applyFilters(); });
    $("#filter-watchlist").addEventListener("change", (e) => { state.watch = e.target.value; applyFilters(); });
    $("#sort-by").addEventListener("change", (e) => { state.sort = e.target.value; applyFilters(); });
    let debounce = 0;
    $("#filter-search").addEventListener("input", (e) => {
      const v = e.target.value.trim().toLowerCase();
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => { state.search = v; applyFilters(); }, 140);
    });
    $$("#col-toggle input").forEach((box) => {
      box.addEventListener("change", () => {
        state.visible[box.dataset.col] = box.checked;
        applyFilters();
      });
    });
  }

  // ---------- 6. board table with inline farm rows ----------
  const HEAD = [
    ["rank", "#"], ["name", "Protocol"], ["cat", "Category"], ["chains", "Chains"], ["tvl", "TVL"],
    ["chg", "7d"], ["mcap", "Mcap"], ["implied", "Implied"], ["band", "Band"],
    ["odds", "Odds"], ["cohort", "Cohort"], ["net", "Net $/hr"], ["verdict", "Verdict"]
  ];

  function renderBoard(rows) {
    const head = $("#board-table thead tr");
    const body = $("#tbody");
    if (!head || !body) return;
    const cols = HEAD.filter((h) => state.visible[h[0]]);
    head.innerHTML = cols.map((h) => "<th>" + esc(h[1]) + "</th>").join("") + '<th class="farm-toggle-cell"></th>';

    const out = [];
    for (const r of rows) {
      const cells = [];
      for (const h of cols) {
        const k = h[0];
        if (k === "rank") cells.push('<td class="rank">' + r.rank + "</td>");
        else if (k === "name") cells.push('<td class="name-cell"><span class="proto-name">' + esc(r.name) +
          '</span><span class="proto-slug mono">' + esc(r.slug) + "</span></td>");
        else if (k === "cat") cells.push('<td class="cat">' + esc(r.category || "—") + "</td>");
        else if (k === "chains") cells.push('<td class="chains">' + chainsHtml(r.chains) + "</td>");
        else if (k === "tvl") cells.push('<td class="num tvl">' + usd(r.tvl_usd) + "</td>");
        else if (k === "chg") {
          const c = r.change_7d === null ? "" : r.change_7d >= 0 ? "pos" : "neg";
          cells.push('<td class="num chg ' + c + '">' + pct(r.change_7d) + "</td>");
        } else if (k === "mcap") cells.push('<td class="num mcap">' + (r.mcap_usd === null ? "—" : usd(r.mcap_usd)) + "</td>");
        else if (k === "implied") cells.push('<td class="num implied">' + usd(r.implied_value_usd) + "</td>");
        else if (k === "band") {
          const spark = CH() ? CH().sparkline([r.implied_low_usd, r.implied_value_usd, r.implied_high_usd], { width: 86, height: 20 }) : "";
          cells.push('<td class="num band">' + spark + '<span class="mono"> ' + usd(r.implied_low_usd) + " – " + usd(r.implied_high_usd) + "</span></td>");
        } else if (k === "odds") cells.push('<td class="num odds">' + (100 * r.token_odds).toFixed(1) + "%</td>");
        else if (k === "cohort") cells.push('<td class="cohort">' + esc(r.token_odds_cohort) + "</td>");
        else if (k === "net") {
          const c = r.net_hourly_yield_usd >= 0 ? "pos" : "neg";
          cells.push('<td class="num net ' + c + '">' + (r.net_hourly_yield_usd >= 0 ? "+" : "") + f2(r.net_hourly_yield_usd) + "</td>");
        } else if (k === "verdict") cells.push('<td class="verdict">' + verdictHtml(r.verdict) + "</td>");
      }
      out.push('<tr class="' + (r.is_watchlist ? "watchlist" : "discovered") + '" data-slug="' + esc(r.slug) + '">' +
        cells.join("") +
        '<td class="farm-toggle-cell"><button class="farm-toggle" type="button" data-slug="' + esc(r.slug) +
        '" aria-expanded="false" title="Toggle the farm plan">▸</button></td></tr>');
      out.push('<tr class="farm-row" id="farm-' + esc(r.slug) + '" hidden><td colspan="' + (cols.length + 1) +
        '"><div class="farm-panel">' + farmStepsHtml(r.farm_steps) + "</div></td></tr>");
    }
    body.innerHTML = out.join("");

    $$(".farm-toggle").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const row = document.getElementById("farm-" + btn.dataset.slug);
        if (!row) return;
        const open = !row.hidden;
        row.hidden = open;
        btn.textContent = open ? "▸" : "▾";
        btn.setAttribute("aria-expanded", String(!open));
      });
    });
    $$("#tbody tr[data-slug]").forEach((tr) => {
      tr.addEventListener("click", () => openDrawer(tr.dataset.slug));
    });
  }

  // ---------- 7. live comparables ----------
  const liveBody = $("#live-body");
  if (liveBody) {
    liveBody.innerHTML = (RADAR.live || []).map((p) => {
      const c = p.change_7d === null ? "" : p.change_7d >= 0 ? "pos" : "neg";
      return '<tr data-slug="' + esc(p.slug) + '">' +
        '<td class="name-cell"><span class="proto-name">' + esc(p.name) + '</span><span class="proto-slug mono">' + esc(p.slug) + "</span></td>" +
        '<td class="cat">' + esc(p.category || "—") + "</td>" +
        '<td class="chains">' + chainsHtml(p.chains) + "</td>" +
        '<td class="num tvl">' + usd(p.tvl_usd) + "</td>" +
        '<td class="num mcap">' + (p.mcap_usd === null ? "—" : usd(p.mcap_usd)) + "</td>" +
        '<td class="num chg ' + c + '">' + pct(p.change_7d) + "</td>" +
        '<td class="num ratio">' + (p.mcap_tvl_ratio === null ? "—" : f2(p.mcap_tvl_ratio)) + "</td></tr>";
    }).join("");
  }

  // ---------- 8. cohort table ----------
  const cohortBody = $("#cohort-body");
  if (cohortBody) {
    cohortBody.innerHTML = (V.cohort_table || []).map((c) =>
      "<tr><td>" + esc(c.label) + '</td><td class="num">' + (100 * c.hazard).toFixed(1) + "%</td>" +
      '<td class="num">' + (100 * c.f_age).toFixed(1) + "%</td>" +
      '<td class="num">' + (100 * c.odds24).toFixed(1) + "%</td>" +
      '<td class="num">' + c.sample_count + "</td></tr>"
    ).join("");
  }

  // ---------- 9. scenario card ----------
  const scCard = $("#scenario-card");
  if (scCard) {
    const parts = [
      ["Deposit", usd(S.deposit_usd)],
      ["Drop pool share", (100 * (S.drop_pool_share || 0)).toFixed(0) + "%"],
      ["Horizon", (S.horizon_weeks || 0) + " weeks"],
      ["Estimated hours", f2(S.estimated_hours) + " h"],
      ["Hurdle", usd(S.hurdle_usd_per_hour) + "/hr"],
      ["Hurdle net", usd(S.hurdle_net_usd)],
      ["Watchlist implied", usd(L.total_implied_watchlist_usd)],
      ["Priced comps", String(L.priced_comps || 0)],
      ["Excluded", String(L.excluded_or_unpriced || 0)],
      ["Total protocols", String(L.total || 0)],
      ["Board rows", String(RADAR.board_size)],
      ["Model version", RADAR.model_version]
    ];
    scCard.innerHTML = '<h3>Representative Farm Scenario &amp; Ledger</h3><div class="scenario-grid">' +
      parts.map((p) => '<div><span class="sc-label">' + esc(p[0]) + '</span><span class="sc-value">' + esc(p[1]) + "</span></div>").join("") +
      "</div>";
  }

  // ---------- 10. validation panel ----------
  const valHost = $("#validation-content");
  if (valHost) {
    const rows = [
      ["Protocols in snapshot", V.n_protocols],
      ["Priced peers", V.n_priced_peers],
      ["With a token record", V.n_with_token_record],
      ["Pre-token", V.n_no_token],
      ["Odds train / test", (V.n_odds_train || 0) + " / " + (V.n_odds_test || 0)],
      ["OLS slope", f4(OLS.slope)],
      ["OLS intercept", f4(OLS.intercept)],
      ["OLS R²", f4(OLS.r2)],
      ["Flat median multiple", f4(OLS.flat_median_multiple)],
      ["Miss in-sample (model / flat)", f4(MISS.model_in_sample) + " / " + f4(MISS.flat_in_sample)],
      ["Miss LOO (model / flat)", f4(MISS.model_loo) + " / " + f4(MISS.flat_loo)],
      ["Miss walk-forward (model / flat)", f4(MISS.model_walkforward) + " / " + f4(MISS.flat_walkforward)],
      ["Walk-forward n", MISS.walkforward_n],
      ["Coverage P25-P75 in / WF", (100 * (C.p25_p75_in || 0)).toFixed(1) + "% / " + (100 * (C.p25_p75_wf || 0)).toFixed(1) + "%"],
      ["Coverage P10-P90 in / WF", (100 * (C.p10_p90_in || 0)).toFixed(1) + "% / " + (100 * (C.p10_p90_wf || 0)).toFixed(1) + "%"],
      ["Base rate", f4(B.base_rate)],
      ["Brier in-sample / base", f4(B.brier_in) + " / " + f4(B.brier_base)],
      ["Brier walk-forward / base", f4(B.brier_walkforward) + " / " + f4(B.brier_base_walkforward)],
      ["Accuracy walk-forward", (100 * (B.accuracy_walkforward || 0)).toFixed(2) + "%"],
      ["Checksum", L.sha256_checksum],
      ["Checksum source", L.checksum_source]
    ];
    valHost.innerHTML = rows.map((r) =>
      '<div class="val-row"><span>' + esc(r[0]) + '</span><span class="mono">' + esc(r[1]) + "</span></div>"
    ).join("");
  }

  // ---------- 11. detail drawer ----------
  function openDrawer(slug) {
    const r = RADAR.rows.find((x) => x.slug === slug);
    const drawer = $("#drawer");
    const host = $("#drawer-content");
    if (!r || !drawer || !host) return;
    const pairs = [
      ["Rank", "#" + r.rank],
      ["Category", r.category || "—"],
      ["Chains", (r.chains || []).join(", ") || "—"],
      ["TVL", usd(r.tvl_usd)],
      ["7d change", pct(r.change_7d)],
      ["Market cap", r.mcap_usd === null ? "—" : usd(r.mcap_usd)],
      ["Listed", r.listed_at || "unknown"],
      ["Age", r.age_days === null ? "unknown" : r.age_days + " days"],
      ["Implied value", usd(r.implied_value_usd)],
      ["Confidence band", usd(r.implied_low_usd) + " – " + usd(r.implied_high_usd)],
      ["Growth multiplier", f4(r.growth_multiplier)],
      ["Patience multiplier", f4(r.patience_multiplier)],
      ["Breadth multiplier", f4(r.breadth_multiplier)],
      ["Launch odds", (100 * r.token_odds).toFixed(2) + "% (" + r.token_odds_cohort + ")"],
      ["Annual hazard", (100 * r.annual_hazard).toFixed(2) + "%"],
      ["Estimated wallets", String(r.est_wallets)],
      ["Expected drop", usd(r.expected_drop_usd)],
      ["Farm gas", usd(r.total_farm_gas_usd)],
      ["Farm hours", f2(r.farm_hours) + " h"],
      ["Net $/hour", (r.net_hourly_yield_usd >= 0 ? "+" : "") + f2(r.net_hourly_yield_usd)],
      ["Watchlist", r.is_watchlist ? "curated" : "discovered"],
      ["Verdict", r.verdict]
    ];
    host.innerHTML =
      '<h3>' + esc(r.name) + " " + verdictHtml(r.verdict) + '</h3>' +
      '<div class="proto-slug mono">' + esc(r.slug) + "</div>" +
      '<div class="detail-grid">' + pairs.map((p) =>
        '<div><span class="dl-label">' + esc(p[0]) + '</span><span class="dl-value">' + esc(p[1]) + "</span></div>").join("") +
      "</div>" +
      '<h4>Farm plan</h4><div class="detail-farm">' + farmStepsHtml(r.farm_steps) + '</div>';
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
  }

  function closeDrawer() {
    const drawer = $("#drawer");
    if (!drawer) return;
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }

  const closeBtn = $(".drawer-close");
  if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
  const drawerNode = $("#drawer");
  if (drawerNode) {
    drawerNode.addEventListener("click", (e) => { if (e.target === drawerNode) closeDrawer(); });
  }

  // ---------- 12. toast ----------
  let toastTimer = 0;
  function toast(msg) {
    const node = $("#toast");
    if (!node) return;
    node.textContent = msg;
    node.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => node.classList.remove("show"), 2400);
  }

  // ---------- 13. keyboard ----------
  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
      if (e.key === "Escape") e.target.blur();
      return;
    }
    if (e.key === "f") {
      const first = $(".farm-toggle");
      if (first) first.click();
    } else if (e.key === "Escape") {
      $$(".farm-toggle").forEach((btn) => {
        const row = document.getElementById("farm-" + btn.dataset.slug);
        if (row && !row.hidden) { row.hidden = true; btn.textContent = "▸"; btn.setAttribute("aria-expanded", "false"); }
      });
      closeDrawer();
    } else if (e.key === "/") {
      e.preventDefault();
      const box = $("#filter-search");
      if (box) box.focus();
    }
  });

  // ---------- 14. first paint ----------
  applyFilters();

  // ---------- 15. public hooks for QA ----------
  window.RadarUI = {
    openDrawer,
    closeDrawer,
    applyFilters,
    get state() { return state; },
    counts() {
      return {
        rows: RADAR.rows.length,
        farmToggle: $$(".farm-toggle").length,
        kpis: $$(".kpi-card").length,
        meth: $$(".meth-card").length,
        validation: $$(".val-row").length,
        cohorts: $$("#cohort-body tr").length,
        live: $$("#live-body tr").length
      };
    }
  };
})();