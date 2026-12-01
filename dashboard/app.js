/* TOKEN RADAR — the board, the detail drawer and the filters.
   Plain browser JavaScript: no framework, no build step, no imports. */
(function () {
  "use strict";

  var RADAR = window.RADAR || null;
  var CHART = window.RADARCHART || null;
  var state = {
    rows: [],
    view: [],
    q: "",
    verdict: "",
    category: "",
    watchOnly: false,
    sortKey: "rank",
    sortDir: 1,
    openSlug: null
  };

  var COLUMNS = [
    { key: "rank", label: "#", cls: "num" },
    { key: "name", label: "Protocol", cls: "" },
    { key: "category", label: "Category", cls: "" },
    { key: "tvl_usd", label: "TVL", cls: "num" },
    { key: "age_days", label: "Age", cls: "num" },
    { key: "implied_value_usd", label: "Implied value", cls: "num" },
    { key: "verdict", label: "Verdict", cls: "" },
    { key: "net_hourly_yield_usd", label: "$ / hour", cls: "num" }
  ];

  function $(id) {
    return document.getElementById(id);
  }

  function h(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function money(value) {
    if (value === null || value === undefined || !isFinite(value)) return "—";
    var abs = Math.abs(value);
    if (abs >= 1e12) return "$" + (value / 1e12).toFixed(2) + "T";
    if (abs >= 1e9) return "$" + (value / 1e9).toFixed(2) + "B";
    if (abs >= 1e6) return "$" + (value / 1e6).toFixed(1) + "M";
    if (abs >= 1e3) return "$" + (value / 1e3).toFixed(1) + "K";
    if (abs >= 1) return "$" + value.toFixed(0);
    return "$" + value.toFixed(2);
  }

  function pct(value, digits) {
    if (value === null || value === undefined || !isFinite(value)) return "—";
    return (value * 100).toFixed(digits === undefined ? 1 : digits) + "%";
  }

  function signedPct(value) {
    if (value === null || value === undefined || !isFinite(value)) return "—";
    var sign = value > 0 ? "+" : "";
    return sign + value.toFixed(1) + "%";
  }

  function age(value) {
    if (!isFinite(value) || value <= 0) return "—";
    if (value >= 365) return (value / 365).toFixed(1) + "y";
    if (value >= 30) return Math.round(value / 30) + "mo";
    return Math.round(value) + "d";
  }

  function chainChips(chains) {
    var wrap = h("span", "chains");
    var list = Array.isArray(chains) ? chains.slice(0, 3) : [];
    for (var i = 0; i < list.length; i++) {
      wrap.appendChild(h("span", "chain", list[i]));
    }
    if (Array.isArray(chains) && chains.length > 3) {
      wrap.appendChild(h("span", "chain", "+" + (chains.length - 3)));
    }
    return wrap;
  }

  function toast(message) {
    var node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.className = "show";
    window.clearTimeout(toast._timer);
    toast._timer = window.setTimeout(function () {
      node.className = "";
    }, 1800);
  }

  /* ---------- head: badges, meta strip, KPIs ---------- */

  function renderHeader() {
    var badges = $("integrity-badges");
    var meta = $("meta-strip");
    if (badges) {
      badges.innerHTML = "";
      var checks = [
        ["model " + (RADAR.model_version || "—"), "ok"],
        ["floor " + money(RADAR.floor_usd), ""],
        [RADAR.board_size + " rows", ""],
        [RADAR.watchlist_size + " watchlist", "warn"]
      ];
      for (var i = 0; i < checks.length; i++) {
        badges.appendChild(h("span", "badge " + checks[i][1], checks[i][0]));
      }
    }
    if (meta) {
      meta.innerHTML = "";
      var pairs = [
        ["as of", RADAR.as_of || "—"],
        ["source", RADAR.source || "—"],
        ["peer multiple", RADAR.model ? (RADAR.model.peer_multiple * 100).toFixed(1) + "% of TVL" : "—"],
        ["OLS R2", RADAR.model && isFinite(RADAR.model.ols_r2) ? RADAR.model.ols_r2.toFixed(3) : "—"],
        ["Brier", RADAR.validation && RADAR.validation.odds_brier ? RADAR.validation.odds_brier.brier_walkforward.toFixed(3) : "—"]
      ];
      for (var p = 0; p < pairs.length; p++) {
        var span = h("span");
        span.appendChild(h("b", null, pairs[p][0] + " "));
        span.appendChild(document.createTextNode(pairs[p][1]));
        meta.appendChild(span);
      }
    }
  }

  function renderKpis() {
    var host = $("kpi-grid");
    if (!host) return;
    host.innerHTML = "";
    var rows = state.rows;
    var farm = 0;
    var watch = 0;
    var totalImplied = 0;
    var bestYield = 0;
    var bestName = "—";
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.verdict === "FARM") farm += 1;
      if (r.is_watchlist) watch += 1;
      if (isFinite(r.implied_value_usd)) totalImplied += r.implied_value_usd;
      if (isFinite(r.net_hourly_yield_usd) && r.net_hourly_yield_usd > bestYield) {
        bestYield = r.net_hourly_yield_usd;
        bestName = r.name;
      }
    }
    var cards = [
      { label: "Board rows", value: rows.length, foot: RADAR.watchlist_size + " on the house watchlist", cls: "" },
      { label: "FARM calls", value: farm, foot: "worth the gas at the hurdle", cls: "mint" },
      { label: "Watchlist in view", value: watch, foot: "floor " + money(RADAR.floor_usd) + " TVL", cls: "" },
      { label: "Implied value in view", value: money(totalImplied), foot: "sum of every row shown", cls: "mint" },
      { label: "Best $ / hour", value: "$" + bestYield.toFixed(1), foot: bestName, cls: "amber" }
    ];
    for (var c = 0; c < cards.length; c++) {
      var card = h("div", "kpi");
      card.appendChild(h("div", "label", cards[c].label));
      card.appendChild(h("div", "value " + cards[c].cls, cards[c].value));
      card.appendChild(h("div", "foot", cards[c].foot));
      host.appendChild(card);
    }
  }

  /* ---------- the board table ---------- */

  function buildHead() {
    var head = $("board-head");
    if (!head) return;
    head.innerHTML = "";
    for (var i = 0; i < COLUMNS.length; i++) {
      (function (col) {
        var th = h("th", col.cls || null, col.label);
        th.setAttribute("scope", "col");
        th.setAttribute("data-key", col.key);
        th.style.cursor = "pointer";
        th.addEventListener("click", function () {
          if (state.sortKey === col.key) {
            state.sortDir = -state.sortDir;
          } else {
            state.sortKey = col.key;
            state.sortDir = col.key === "rank" || col.key === "name" || col.key === "category" ? 1 : -1;
          }
          apply();
        });
        if (state.sortKey === col.key) {
          th.appendChild(document.createTextNode(state.sortDir > 0 ? " \u2191" : " \u2193"));
        }
        head.appendChild(th);
      })(COLUMNS[i]);
    }
  }

  function matches(row) {
    if (state.watchOnly && !row.is_watchlist) return false;
    if (state.verdict && row.verdict !== state.verdict) return false;
    if (state.category && row.category !== state.category) return false;
    if (!state.q) return true;
    var needle = state.q.toLowerCase();
    if (String(row.name).toLowerCase().indexOf(needle) >= 0) return true;
    if (String(row.slug).toLowerCase().indexOf(needle) >= 0) return true;
    if (String(row.category).toLowerCase().indexOf(needle) >= 0) return true;
    if (Array.isArray(row.chains)) {
      for (var i = 0; i < row.chains.length; i++) {
        if (String(row.chains[i]).toLowerCase().indexOf(needle) >= 0) return true;
      }
    }
    return false;
  }

  function sortRows(rows) {
    var key = state.sortKey;
    var dir = state.sortDir;
    var copy = rows.slice();
    copy.sort(function (a, b) {
      var av = a[key];
      var bv = b[key];
      if (key === "name" || key === "category" || key === "verdict") {
        return String(av).localeCompare(String(bv)) * dir;
      }
      var an = isFinite(av) ? av : -Infinity;
      var bn = isFinite(bv) ? bv : -Infinity;
      if (an === bn) return (a.rank - b.rank);
      return (an - bn) * dir;
    });
    return copy;
  }

  function renderBoard() {
    var body = $("board-body");
    if (!body) return;
    body.innerHTML = "";
    var view = state.view;
    var maxImplied = 0;
    for (var m = 0; m < state.rows.length; m++) {
      if (isFinite(state.rows[m].implied_value_usd) && state.rows[m].implied_value_usd > maxImplied) {
        maxImplied = state.rows[m].implied_value_usd;
      }
    }
    for (var i = 0; i < view.length; i++) {
      var row = view[i];
      var tr = h("tr");
      if (row.is_watchlist) tr.className = "is-watch";
      if (row.slug === state.openSlug) tr.className += " is-open";
      tr.setAttribute("data-slug", row.slug);
      tr.tabIndex = 0;
      tr.addEventListener("click", function (slug) {
        return function () {
          openDetail(slug);
        };
      }(row.slug));
      tr.addEventListener("keydown", function (slug) {
        return function (event) {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openDetail(slug);
          }
        };
      }(row.slug));

      var rankCell = h("td", "rank", row.rank);
      tr.appendChild(rankCell);

      var nameCell = h("td");
      nameCell.appendChild(h("span", "name", row.name));
      nameCell.appendChild(h("span", "slug", row.slug));
      tr.appendChild(nameCell);

      tr.appendChild(h("td", "muted", row.category || "—"));
      tr.appendChild(h("td", "num", money(row.tvl_usd)));
      tr.appendChild(h("td", "num", age(row.age_days)));

      var impliedCell = h("td", "num");
      var barWrap = h("span", "bar-cell");
      var width = maxImplied > 0 ? Math.max(2, Math.round((row.implied_value_usd / maxImplied) * 46)) : 2;
      var bar = h("span", "bar");
      bar.style.width = width + "px";
      barWrap.appendChild(bar);
      barWrap.appendChild(h("span", null, money(row.implied_value_usd)));
      impliedCell.appendChild(barWrap);
      tr.appendChild(impliedCell);

      var verdictCell = h("td");
      var tag = h("span", "tag " + (row.verdict || "SKIP"), row.verdict || "—");
      verdictCell.appendChild(tag);
      tr.appendChild(verdictCell);

      var yieldCell = h("td", "num");
      if (isFinite(row.net_hourly_yield_usd)) {
        yieldCell.appendChild(h("span", row.net_hourly_yield_usd > 0 ? "pos" : "neg", "$" + row.net_hourly_yield_usd.toFixed(1)));
      } else {
        yieldCell.textContent = "—";
      }
      tr.appendChild(yieldCell);

      body.appendChild(tr);
    }
    var count = $("count");
    if (count) {
      count.textContent = view.length + " of " + state.rows.length + " rows";
    }
    if (!view.length) {
      var empty = h("tr");
      var cell = h("td", "muted", "No protocol matches these filters. Reset them to see the board.");
      cell.colSpan = COLUMNS.length;
      cell.style.padding = "22px";
      empty.appendChild(cell);
      body.appendChild(empty);
    }
  }

  /* ---------- detail drawer ---------- */

  function openDetail(slug) {
    var row = null;
    for (var i = 0; i < state.rows.length; i++) {
      if (state.rows[i].slug === slug) {
        row = state.rows[i];
        break;
      }
    }
    if (!row) return;
    state.openSlug = slug;
    renderBoard();
    var drawer = $("drawer");
    var content = $("drawer-content");
    if (!drawer || !content) return;
    content.innerHTML = "";

    var head = h("div", "detail-head");
    head.appendChild(h("h2", null, row.name));
    head.appendChild(h("span", "tag " + (row.verdict || "SKIP"), row.verdict || "—"));
    head.id = "drawer-title";
    content.appendChild(head);
    content.appendChild(h("div", "detail-sub", "#" + row.rank + " · " + row.slug + " · " + (row.category || "unclassified")));

    var grid = h("div", "detail-grid");
    var facts = [
      ["Implied value", money(row.implied_value_usd), "mint"],
      ["Range", money(row.implied_low_usd) + " – " + money(row.implied_high_usd), ""],
      ["TVL", money(row.tvl_usd), ""],
      ["7d change", signedPct(row.change_7d), ""],
      ["Age", age(row.age_days), ""],
      ["Launch odds", pct(row.token_odds), ""],
      ["Odds cohort", row.token_odds_cohort || "—", ""],
      ["Est. wallets", isFinite(row.est_wallets) ? row.est_wallets.toLocaleString() : "—", ""],
      ["Expected drop", row.expected_drop_usd === null ? "—" : money(row.expected_drop_usd), ""],
      ["Farm hours", isFinite(row.farm_hours) ? row.farm_hours.toFixed(1) + " h" : "—", ""],
      ["Gas to farm", money(row.total_farm_gas_usd), ""],
      ["Net $ / hour", isFinite(row.net_hourly_yield_usd) ? "$" + row.net_hourly_yield_usd.toFixed(2) : "—", "mint"]
    ];
    for (var f = 0; f < facts.length; f++) {
      var item = h("div", "detail-item");
      item.appendChild(h("div", "k", facts[f][0]));
      item.appendChild(h("div", "v " + facts[f][2], facts[f][1]));
      grid.appendChild(item);
    }
    content.appendChild(grid);

    var mults = h("div", "detail-grid");
    var multipliers = [
      ["Growth", row.growth_multiplier],
      ["Patience", row.patience_multiplier],
      ["Breadth", row.breadth_multiplier]
    ];
    for (var mi = 0; mi < multipliers.length; mi++) {
      var box = h("div", "detail-item");
      box.appendChild(h("div", "k", multipliers[mi][0] + " multiplier"));
      box.appendChild(h("div", "v", isFinite(multipliers[mi][1]) ? "x" + multipliers[mi][1].toFixed(3) : "—"));
      mults.appendChild(box);
    }
    content.appendChild(h("h3", "hint", "Chains"));
    content.appendChild(chainChips(row.chains));
    content.appendChild(mults);

    content.appendChild(h("h3", "hint", "Farm this protocol"));
    if (Array.isArray(row.farm_steps) && row.farm_steps.length) {
      var list = h("ol", "steps");
      for (var s = 0; s < row.farm_steps.length; s++) {
        var step = row.farm_steps[s];
        var li = h("li", null, step.text);
        var meta = [];
        if (step.cost) meta.push("cost: " + step.cost);
        if (step.time) meta.push("time: " + step.time);
        if (meta.length) li.appendChild(h("span", "step-meta", meta.join(" · ")));
        list.appendChild(li);
      }
      content.appendChild(list);
    } else {
      content.appendChild(h("p", "muted", "No farm plan for this protocol."));
    }

    if (row.verdict !== "FARM") {
      var warn = h("div", "warn-box");
      warn.textContent = "This row is a " + (row.verdict || "SKIP") + " call: the model does not expect the reward to clear the farming hurdle at the stated gas and time.";
      content.appendChild(warn);
    }

    var note = h("p", "hint");
    note.style.marginTop = "14px";
    note.textContent = "Implied value is this board's own claim, not a make.fun prediction of whether or when a token is issued.";
    content.appendChild(note);

    drawer.setAttribute("aria-hidden", "false");
    var close = $("drawer-close");
    if (close) close.focus();
  }

  function closeDetail() {
    var drawer = $("drawer");
    if (drawer) drawer.setAttribute("aria-hidden", "true");
    state.openSlug = null;
    renderBoard();
  }

  /* ---------- secondary tables and panels ---------- */

  function renderLive() {
    var body = $("live-body");
    if (!body || !Array.isArray(RADAR.live)) return;
    body.innerHTML = "";
    var rows = RADAR.live.slice().sort(function (a, b) {
      return (b.mcap_tvl_ratio || 0) - (a.mcap_tvl_ratio || 0);
    });
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var tr = h("tr");
      tr.appendChild(h("td", null, r.name));
      tr.appendChild(h("td", "muted", r.category || "—"));
      var chainCell = h("td");
      chainCell.appendChild(chainChips(r.chains));
      tr.appendChild(chainCell);
      tr.appendChild(h("td", "num", money(r.tvl_usd)));
      tr.appendChild(h("td", "num", money(r.mcap_usd)));
      var changeCell = h("td", "num");
      changeCell.appendChild(h("span", (r.change_7d || 0) >= 0 ? "pos" : "neg", signedPct(r.change_7d)));
      tr.appendChild(changeCell);
      tr.appendChild(h("td", "num", isFinite(r.mcap_tvl_ratio) ? "x" + r.mcap_tvl_ratio.toFixed(2) : "—"));
      body.appendChild(tr);
    }
  }

  function renderCohorts() {
    var table = RADAR.validation && RADAR.validation.cohort_table;
    var body = $("cohort-body");
    if (!body || !Array.isArray(table)) return;
    body.innerHTML = "";
    for (var i = 0; i < table.length; i++) {
      var c = table[i];
      var tr = h("tr");
      tr.appendChild(h("td", null, c.label));
      tr.appendChild(h("td", "num", pct(c.hazard)));
      tr.appendChild(h("td", "num", pct(c.f_age)));
      tr.appendChild(h("td", "num", pct(c.odds24)));
      tr.appendChild(h("td", "num", isFinite(c.sample_count) ? c.sample_count : "—"));
      body.appendChild(tr);
    }
    var host = $("cohort-chart");
    if (host && CHART) {
      CHART.cohortBars(host, table.map(function (c) {
        return { cohort: c.label, odds: c.odds24 };
      }));
    }
  }

  function renderScenario() {
    var host = $("scenario-card");
    var sc = RADAR.validation && RADAR.validation.scenario;
    if (!host || !sc) return;
    host.innerHTML = "";
    host.appendChild(h("div", "scenario-title", "What one farmer's position looks like"));
    var lines = [
      ["Deposit", money(sc.deposit_usd)],
      ["Share of the drop pool", pct(sc.drop_pool_share)],
      ["Horizon", sc.horizon_weeks + " weeks"],
      ["Estimated hours of work", sc.estimated_hours + " h"],
      ["Hurdle", money(sc.hurdle_usd_per_hour) + " / hour (" + money(sc.hurdle_net_usd) + " net)"]
    ];
    for (var i = 0; i < lines.length; i++) {
      var row = h("div", "scenario-row");
      row.appendChild(h("span", null, lines[i][0]));
      row.appendChild(h("span", null, lines[i][1]));
      host.appendChild(row);
    }
  }

  function renderValidation() {
    var host = $("validation-content");
    if (!host) return;
    var v = RADAR.validation || {};
    var brier = v.odds_brier || {};
    var miss = v.miss_multiplicative || {};
    var ols = v.ols || {};
    host.innerHTML = "";
    var table = document.createElement("table");
    var headRow = document.createElement("tr");
    ["Measure", "Model", "Flat baseline", "Reading"].forEach(function (label) {
      headRow.appendChild(h("th", null, label));
    });
    table.appendChild(headRow);
    var rows = [
      ["Multiplicative miss (in sample)", miss.model_in_sample, miss.flat_in_sample, "lower is better"],
      ["Multiplicative miss (leave one out)", miss.model_loo, miss.flat_loo, "lower is better"],
      ["Multiplicative miss (walk forward)", miss.model_walkforward, miss.flat_walkforward, "lower is better"],
      ["Brier (in sample)", brier.brier_in, brier.brier_base, "lower is better"],
      ["Brier (walk forward)", brier.brier_walkforward, brier.brier_base_walkforward, "lower is better"],
      ["Odds accuracy (walk forward)", brier.accuracy_walkforward, null, "higher is better"]
    ];
    for (var i = 0; i < rows.length; i++) {
      var tr = document.createElement("tr");
      tr.appendChild(h("td", null, rows[i][0]));
      tr.appendChild(h("td", "num", isFinite(rows[i][1]) ? Number(rows[i][1]).toFixed(4) : "—"));
      tr.appendChild(h("td", "num", isFinite(rows[i][2]) ? Number(rows[i][2]).toFixed(4) : "—"));
      tr.appendChild(h("td", "muted", rows[i][3]));
      table.appendChild(tr);
    }
    host.appendChild(table);
    var facts = [
      "Protocols in the snapshot: " + (v.n_protocols || "—"),
      "Priced peers: " + (v.n_priced_peers || "—") + " · with a token record: " + (v.n_with_token_record || "—") + " · records no token: " + (v.n_no_token || "—"),
      "Odds model trained on " + (v.n_odds_train || "—") + " protocols, tested on " + (v.n_odds_test || "—"),
      "OLS on log implied value: slope " + (isFinite(ols.slope) ? ols.slope.toFixed(3) : "—") + ", R2 " + (isFinite(ols.r2) ? ols.r2.toFixed(3) : "—"),
      "Band coverage (walk forward): 25-75 holds " + pct(v.coverage && v.coverage.p25_p75_wf) + ", 10-90 holds " + pct(v.coverage && v.coverage.p10_p90_wf)
    ];
    var ul = document.createElement("ul");
    ul.style.cssText = "margin:12px 0 0;padding-left:18px;line-height:1.7";
    for (var f = 0; f < facts.length; f++) {
      var li = document.createElement("li");
      li.textContent = facts[f];
      ul.appendChild(li);
    }
    host.appendChild(ul);
  }

  function renderMethodology() {
    var host = $("methodology-content");
    if (!host) return;
    var m = RADAR.model || {};
    host.innerHTML = "";
    var pillars = [
      ["Peer multiple", "A priced peer's market cap over its TVL, at the " + pct(m.peer_multiple, 1) + " median, is what a token of the same shape is worth today."],
      ["Growth", "TVL change over 7 days, clamped to " + m.growth_floor + "% and +" + m.growth_cap + "%, weighted " + m.growth_weight + "."],
      ["Patience", "A protocol tracked for longer than " + Math.round((m.maturity_days || 1095) / 365) + " years earns the maturity floor of " + m.maturity_floor + "."],
      ["Breadth", "Chains and categories the protocol spans widen the audience a token would reach."],
      ["Launch odds", "Age-cohort hazards, fitted from the snapshot's own token records, give the chance a token is issued within two years."],
      ["Expected drop", "The implied value times the launch odds, divided across the farmers the model expects to show up."],
      ["Gas and time", "A far-merged farm plan carries its costs so the reader sees net dollars per hour, not gross."],
      ["Hurdle", "A row is FARM only when the net hourly yield clears the hurdle the scenario sets."]
    ];
    for (var i = 0; i < pillars.length; i++) {
      var div = h("div", "pillar");
      div.appendChild(h("b", null, pillars[i][0] + " — "));
      div.appendChild(document.createTextNode(pillars[i][1]));
      host.appendChild(div);
    }
    var note = h("p", "hint");
    note.textContent = "Model " + (RADAR.model_version || "—") + " · rows ranked by implied value, rank 1 the most valuable. Implied value is the entry's claim, never a make.fun prediction.";
    host.appendChild(note);
  }

  /* ---------- filters ---------- */

  function buildCategories() {
    var select = $("category");
    if (!select) return;
    var seen = {};
    var list = [];
    for (var i = 0; i < state.rows.length; i++) {
      var c = state.rows[i].category;
      if (c && !seen[c]) {
        seen[c] = true;
        list.push(c);
      }
    }
    list.sort();
    for (var k = 0; k < list.length; k++) {
      var option = document.createElement("option");
      option.value = list[k];
      option.textContent = list[k];
      select.appendChild(option);
    }
  }

  function wireControls() {
    var q = $("q");
    if (q) {
      q.addEventListener("input", function () {
        state.q = q.value.trim();
        apply();
      });
    }
    var verdict = $("verdict");
    if (verdict) {
      verdict.addEventListener("change", function () {
        state.verdict = verdict.value;
        apply();
      });
    }
    var category = $("category");
    if (category) {
      category.addEventListener("change", function () {
        state.category = category.value;
        apply();
      });
    }
    var watch = $("watch-only");
    if (watch) {
      watch.addEventListener("change", function () {
        state.watchOnly = watch.checked;
        apply();
      });
    }
    var reset = $("reset");
    if (reset) {
      reset.addEventListener("click", function () {
        state.q = "";
        state.verdict = "";
        state.category = "";
        state.watchOnly = false;
        if (q) q.value = "";
        if (verdict) verdict.value = "";
        if (category) category.value = "";
        if (watch) watch.checked = false;
        apply();
        toast("Filters reset");
      });
    }
    var close = $("drawer-close");
    if (close) close.addEventListener("click", closeDetail);
    var drawer = $("drawer");
    if (drawer) {
      drawer.addEventListener("click", function (event) {
        if (event.target === drawer) closeDetail();
      });
    }
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeDetail();
    });
  }

  function apply() {
    var filtered = [];
    for (var i = 0; i < state.rows.length; i++) {
      if (matches(state.rows[i])) filtered.push(state.rows[i]);
    }
    state.view = sortRows(filtered);
    renderKpis();
    renderBoard();
    if (CHART) {
      var hist = $("hist-chart");
      if (hist) CHART.histogram(hist, state.view);
      var sc = $("scatter-chart");
      if (sc) CHART.scatter(sc, state.view);
    }
  }

  function boot() {
    if (!RADAR || !Array.isArray(RADAR.rows)) {
      var body = $("board-body");
      if (body) {
        var tr = document.createElement("tr");
        var td = h("td", "muted", "data.js did not load: the board needs ../data.js beside the page.");
        td.colSpan = COLUMNS.length;
        tr.appendChild(td);
        body.appendChild(tr);
      }
      return;
    }
    state.rows = RADAR.rows.slice();
    renderHeader();
    buildHead();
    buildCategories();
    wireControls();
    renderLive();
    renderCohorts();
    renderScenario();
    renderValidation();
    renderMethodology();
    apply();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
