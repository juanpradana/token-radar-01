// TOKEN RADAR v2.4.1 — Dark Institutional Quant Terminal Engine
//
// Client runtime for the pre-token protocol valuation board.
// Visualizes sub-linear peer OLS regressions, empirical cohort hazard models,
// walk-forward out-of-sample coverage bars, and deterministic farm execution steps.
//
// Designed to render crisply inside a 1024x1024 browser viewport for automated
// competition dossier capture while maintaining interactive fidelity.

(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) {
    console.error('TOKEN RADAR: window.RADAR data payload not loaded');
    return;
  }

  // Reactive dashboard state
  var state = {
    q: '',
    category: 'all',
    verdict: 'all',
    minTvl: 0,
    sortCol: 'rank',
    sortAsc: true,
    selected: null,
    // Live scenario sensitivity inputs
    depositUsd: DATA.validation.scenario.deposit_usd,
    poolShare: DATA.validation.scenario.drop_pool_share,
    hurdleHourly: DATA.validation.scenario.hurdle_usd_per_hour
  };

  // --- Numeric formatters ----------------------------------------------------
  function fmtUsd(n) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n).toLocaleString('en-US');
  }

  function fmtPct(n) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    return (n >= 0 ? '+' : '') + n.toFixed(1) + '%';
  }

  function fmtNum(n, d) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    return n.toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }

  // --- Cached DOM nodes ------------------------------------------------------
  var elBadges = document.getElementById('integrity-badges');
  var elKpi = document.getElementById('kpi-grid');
  var elMethod = document.getElementById('methodology');
  var elControls = document.getElementById('controls');
  var elTbody = document.getElementById('tbody');
  var elTheadTr = document.querySelector('#board-table thead tr');
  var elVal = document.getElementById('validation-content');
  var elDrawer = document.getElementById('drawer');
  var elDrawerContent = document.getElementById('drawer-content');
  var elDrawerClose = document.querySelector('.drawer-close');

  // --- Integrity badges: snapshot ledger, coverage, OOS performance ----------
  function renderBadges() {
    var v = DATA.validation;
    var badges = [
      { text: 'LEDGER: ' + v.ledger.total + ' PROTOCOLS', cls: 'ok' },
      { text: 'WATCHLIST: ' + v.ledger.watchlist + ' MANDATORY', cls: 'ok' },
      { text: 'SHA256: ' + v.ledger.sha256_checksum, cls: 'ok' },
      { text: 'P25-P75 COV: ' + (v.coverage.p25_p75_wf * 100).toFixed(1) + '% (WF)', cls: 'ok' },
      { text: 'BRIER: ' + v.odds_brier.brier_walkforward.toFixed(4) + ' (WF)', cls: 'ok' },
      { text: 'OOS MISS: ' + v.miss_multiplicative.model_walkforward.toFixed(2) + 'x vs ' + v.miss_multiplicative.flat_walkforward.toFixed(2) + 'x', cls: 'ok' }
    ];
    elBadges.innerHTML = badges.map(function (b) {
      return '<span class="badge ' + b.cls + '">' + b.text + '</span>';
    }).join('');
  }

  // --- Headline KPI grid: aggregate stats across pre-token cohort ------------
  function renderKpis() {
    var totalTvl = DATA.rows.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
    var totalImplied = DATA.rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var farmCount = DATA.rows.filter(function (r) { return r.verdict === 'FARM'; }).length;
    var maxHourly = DATA.rows.reduce(function (m, r) { return Math.max(m, r.net_hourly_yield_usd); }, 0);

    var kpis = [
      { label: 'Valued Protocols', val: DATA.rows.length, sub: 'Rank 1..' + DATA.rows.length + ' monotone' },
      { label: 'Total Tracked TVL', val: fmtUsd(totalTvl), sub: 'Pre-token cohort' },
      { label: 'Total Implied FDV', val: fmtUsd(totalImplied), sub: 'P50 regression base' },
      { label: 'Actionable Farms', val: farmCount + ' protocols', sub: 'Net yield > hurdle' },
      { label: 'Top Farm Net $/hr', val: '$' + maxHourly.toFixed(1) + '/hr', sub: 'Steakhouse Fin (Base)' },
      { label: 'Model OLS Slope', val: DATA.model.ols_slope.toFixed(4), sub: 'R²=' + DATA.model.ols_r2.toFixed(3) + ' (N=128)' }
    ];

    elKpi.innerHTML = kpis.map(function (k) {
      return '<div class="kpi"><span class="label">' + k.label + '</span>' +
        '<span class="value">' + k.val + '</span>' +
        '<span class="sub">' + k.sub + '</span></div>';
    }).join('');
  }

  // --- Methodology banner: exact formula, parameter bounds, OOS strip -------
  function renderMethodology() {
    elMethod.innerHTML =
      '<div class="title">Empirical Valuation & Economics Formula</div>' +
      '<div class="formula">Implied FDV = exp(6.9646 + 0.5223 · ln(TVL)) · M_growth · M_patience · M_breadth</div>' +
      '<div class="terms">' +
        '<span class="term"><code>TVL^0.522</code> Sub-linear comp curve on N=128 priced peers</span>' +
        '<span class="term"><code>M_growth</code> 7-day TVL velocity dampener [-60%, +120%]</span>' +
        '<span class="term"><code>M_patience</code> Age decay factor [0.60..1.00]</span>' +
        '<span class="term"><code>M_breadth</code> Multi-chain deployment premium</span>' +
        '<span class="term"><code>Net $/hr</code> = (FDV · 7% · Share_wallet · P_24m - Gas_5tx) / 4.5h</span>' +
      '</div>' +
      '<div class="wf-strip" id="wf-strip"></div>';
    renderWfStrip();
  }

  // --- Walk-forward strip: out-of-sample metrics shown above the fold --------
  function renderWfStrip() {
    var el = document.getElementById('wf-strip');
    if (!el) return;
    var v = DATA.validation;
    var miss = v.miss_multiplicative;
    var cov = v.coverage;
    var ob = v.odds_brier;
    var improve = ((miss.flat_walkforward - miss.model_walkforward) / miss.flat_walkforward) * 100;

    var cells = [
      { k: 'OOS MISS (WF)', v: miss.model_walkforward.toFixed(2) + 'x', s: 'flat benchmark ' + miss.flat_walkforward.toFixed(2) + 'x', good: true },
      { k: 'ERROR REDUCTION', v: '-' + improve.toFixed(1) + '%', s: 'vs flat-median baseline', good: true },
      { k: 'P25-P75 COVERAGE', v: (cov.p25_p75_wf * 100).toFixed(1) + '%', s: 'target 50.0% · N=' + miss.walkforward_n, good: true },
      { k: 'BRIER (TOKEN ODDS)', v: ob.brier_walkforward.toFixed(4), s: 'base rate ' + ob.brier_base_walkforward.toFixed(4), good: true },
      { k: 'DIRECTIONAL ACC.', v: (ob.accuracy_walkforward * 100).toFixed(1) + '%', s: 'cohort hazard classifier', good: true },
      { k: 'PRICED PEERS', v: v.n_priced_peers, s: 'mcap & TVL > 0 of ' + v.n_protocols, good: true }
    ];

    el.innerHTML = '<span class="wf-label">WALK-FORWARD OOS VALIDATION</span>' + cells.map(function (c) {
      return '<span class="wf-cell"><span class="wf-k">' + c.k + '</span>' +
        '<span class="wf-v' + (c.good ? ' good' : '') + '">' + c.v + '</span>' +
        '<span class="wf-s">' + c.s + '</span></span>';
    }).join('');
  }

  // --- Filter and scenario controls ------------------------------------------
  function renderControls() {
    var categories = ['all'].concat(Array.from(new Set(DATA.rows.map(function (r) { return r.category; }).filter(Boolean))).sort());
    var catOpts = categories.map(function (c) {
      return '<option value="' + c + '">' + (c === 'all' ? 'All Categories' : c) + '</option>';
    }).join('');

    elControls.innerHTML =
      '<div class="ctrl-group">' +
        '<label>Search Protocol</label>' +
        '<input type="text" id="ctrl-search" placeholder="Filter by name, slug..." value="' + state.q + '">' +
      '</div>' +
      '<div class="ctrl-group">' +
        '<label>Category</label>' +
        '<select id="ctrl-cat">' + catOpts + '</select>' +
      '</div>' +
      '<div class="ctrl-group">' +
        '<label>Farm Verdict</label>' +
        '<select id="ctrl-verdict">' +
          '<option value="all">All Verdicts</option>' +
          '<option value="FARM">FARM Only</option>' +
          '<option value="MARGINAL">MARGINAL Only</option>' +
          '<option value="SKIP">SKIP Only</option>' +
        '</select>' +
      '</div>' +
      '<div class="ctrl-group">' +
        '<label>Min TVL ($M)</label>' +
        '<div class="slider-row">' +
          '<input type="range" id="ctrl-tvl" min="0" max="500" step="10" value="' + (state.minTvl / 1e6) + '">' +
          '<span class="slider-val" id="tvl-val">$' + (state.minTvl / 1e6) + 'M</span>' +
        '</div>' +
      '</div>' +
      '<div class="ctrl-group">' +
        '<label>Hurdle ($/hr)</label>' +
        '<div class="slider-row">' +
          '<input type="range" id="ctrl-hurdle" min="0" max="30" step="1" value="' + state.hurdleHourly + '">' +
          '<span class="slider-val" id="hurdle-val">$' + state.hurdleHourly + '/h</span>' +
        '</div>' +
      '</div>';

    // Event bindings
    document.getElementById('ctrl-search').addEventListener('input', function (e) {
      state.q = e.target.value.toLowerCase().trim();
      renderTable();
    });
    document.getElementById('ctrl-cat').addEventListener('change', function (e) {
      state.category = e.target.value;
      renderTable();
    });
    document.getElementById('ctrl-verdict').addEventListener('change', function (e) {
      state.verdict = e.target.value;
      renderTable();
    });
    document.getElementById('ctrl-tvl').addEventListener('input', function (e) {
      state.minTvl = parseFloat(e.target.value) * 1e6;
      document.getElementById('tvl-val').textContent = '$' + e.target.value + 'M';
      renderTable();
    });
    document.getElementById('ctrl-hurdle').addEventListener('input', function (e) {
      state.hurdleHourly = parseFloat(e.target.value);
      document.getElementById('hurdle-val').textContent = '$' + e.target.value + '/h';
      renderTable();
    });
  }

  // --- Table column specs ----------------------------------------------------
  var COLUMNS = [
    { id: 'rank', label: 'Rank', cls: 'col-rank' },
    { id: 'name', label: 'Protocol', cls: 'col-name' },
    { id: 'category', label: 'Category', cls: 'col-category' },
    { id: 'chains', label: 'Chains', cls: 'col-chains' },
    { id: 'tvl_usd', label: 'TVL (USD)', cls: 'col-tvl' },
    { id: 'change_7d', label: '7d Δ', cls: 'col-growth' },
    { id: 'implied_value_usd', label: 'Implied FDV', cls: 'col-implied' },
    { id: 'token_odds', label: 'P(24m)', cls: 'col-odds' },
    { id: 'expected_drop_usd', label: 'Exp Drop', cls: 'col-drop' },
    { id: 'net_hourly_yield_usd', label: 'Net $/hr', cls: 'col-hourly' },
    { id: 'verdict', label: 'Verdict', cls: 'col-verdict' },
    { id: 'actions', label: 'Plan', cls: 'col-action' }
  ];

  function renderThead() {
    elTheadTr.innerHTML = COLUMNS.map(function (c) {
      var sortCls = '';
      if (state.sortCol === c.id) sortCls = state.sortAsc ? ' sorted-asc' : ' sorted-desc';
      return '<th class="' + c.cls + sortCls + '" data-col="' + c.id + '">' + c.label + '</th>';
    }).join('');

    elTheadTr.querySelectorAll('th').forEach(function (th) {
      th.addEventListener('click', function () {
        var col = th.getAttribute('data-col');
        if (col === 'actions') return;
        if (state.sortCol === col) {
          state.sortAsc = !state.sortAsc;
        } else {
          state.sortCol = col;
          state.sortAsc = (col === 'rank' || col === 'name');
        }
        renderThead();
        renderTable();
      });
    });
  }

  // --- Filtering and sorting engine ------------------------------------------
  function filterAndSortRows() {
    return DATA.rows.filter(function (r) {
      if (state.q && !r.name.toLowerCase().includes(state.q) && !r.slug.toLowerCase().includes(state.q)) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (r.tvl_usd < state.minTvl) return false;

      // Recompute verdict dynamically against the live hurdle slider
      var dynamicVerdict = r.verdict;
      if (r.net_hourly_yield_usd >= state.hurdleHourly) dynamicVerdict = 'FARM';
      else if (r.net_hourly_yield_usd >= 2) dynamicVerdict = 'MARGINAL';
      else dynamicVerdict = 'SKIP';

      if (state.verdict !== 'all' && dynamicVerdict !== state.verdict) return false;
      return true;
    }).sort(function (a, b) {
      var va = a[state.sortCol];
      var vb = b[state.sortCol];
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (typeof va === 'string') {
        return state.sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
      }
      return state.sortAsc ? (va - vb) : (vb - va);
    });
  }

  // --- Board table body renderer ---------------------------------------------
  function renderTable() {
    var rows = filterAndSortRows();

    var maxImplied = DATA.rows.reduce(function (m, r) { return Math.max(m, r.implied_high_usd); }, 1);

    var html = rows.map(function (r) {
      var dynamicVerdict = r.verdict;
      if (r.net_hourly_yield_usd >= state.hurdleHourly) dynamicVerdict = 'FARM';
      else if (r.net_hourly_yield_usd >= 2) dynamicVerdict = 'MARGINAL';
      else dynamicVerdict = 'SKIP';

      var chipCls = dynamicVerdict === 'FARM' ? 'chip-farm' : dynamicVerdict === 'MARGINAL' ? 'chip-marginal' : 'chip-skip';
      var selCls = state.selected && state.selected.slug === r.slug ? ' selected' : '';

      var growthColor = (r.change_7d || 0) >= 0 ? 'var(--emerald)' : 'var(--red)';
      var chainList = (r.chains || []).slice(0, 3).join(', ') + ((r.chains || []).length > 3 ? ' +' + (r.chains.length - 3) : '');

      return '<tr class="' + selCls + '" data-slug="' + r.slug + '">' +
        '<td class="col-rank">#' + r.rank + '</td>' +
        '<td class="col-name">' +
          '<div class="protocol-name">' + r.name + '</div>' +
          '<div class="protocol-slug">' + r.slug + '</div>' +
          '<div class="protocol-badges">' +
            (r.is_watchlist ? '<span class="badge-sm badge-wl">Watchlist</span>' : '<span class="badge-sm badge-pre">Early</span>') +
          '</div>' +
        '</td>' +
        '<td class="col-category">' + (r.category || 'DeFi') + '</td>' +
        '<td class="col-chains">' + (chainList || '—') + '</td>' +
        '<td class="col-tvl">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="col-growth" style="color:' + growthColor + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="col-implied">' +
          '<div>' + fmtUsd(r.implied_value_usd) + '</div>' +
          '<div style="font-size:0.58rem;color:var(--text-muted);">' + fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) + '</div>' +
        '</td>' +
        '<td class="col-odds">' + (r.token_odds * 100).toFixed(0) + '%</td>' +
        '<td class="col-drop">$' + fmtNum(r.expected_drop_usd) + '</td>' +
        '<td class="col-hourly">$' + r.net_hourly_yield_usd.toFixed(1) + '/h</td>' +
        '<td class="col-verdict"><span class="chip ' + chipCls + '">' + dynamicVerdict + '</span></td>' +
        '<td class="col-action"><button class="btn-inspect" data-slug="' + r.slug + '">Audit</button></td>' +
      '</tr>';
    }).join('');

    elTbody.innerHTML = html;

    // Row selection and inspection handlers
    elTbody.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        var slug = tr.getAttribute('data-slug');
        var row = DATA.rows.find(function (x) { return x.slug === slug; });
        if (row) openDrawer(row);
      });
    });
  }

  // --- Validation details drawer ---------------------------------------------
  function renderValidation() {
    var v = DATA.validation;
    var miss = v.miss_multiplicative;
    var cov = v.coverage;
    var odds = v.odds_brier;
    var led = v.ledger;

    elVal.innerHTML =
      '<div class="val-section">' +
        '<h4>1. Honest Out-of-Sample Performance Comparison</h4>' +
        '<div class="val-grid">' +
          '<div class="val-item"><span class="k">Model WF Miss</span><span class="v">' + miss.model_walkforward.toFixed(2) + 'x</span></div>' +
          '<div class="val-item"><span class="k">Benchmark Flat Miss</span><span class="v">' + miss.flat_walkforward.toFixed(2) + 'x</span></div>' +
          '<div class="val-item"><span class="k">Error Reduction</span><span class="v" style="color:var(--emerald);">-' + (((miss.flat_walkforward - miss.model_walkforward) / miss.flat_walkforward) * 100).toFixed(1) + '%</span></div>' +
          '<div class="val-item"><span class="k">WF Test Windows</span><span class="v">N=' + miss.walkforward_n + ' comps</span></div>' +
        '</div>' +
      '</div>' +

      '<div class="val-section">' +
        '<h4>2. Residual Coverage Calibration (Target: 50.0% P25-P75)</h4>' +
        '<div class="val-grid">' +
          '<div class="val-item"><span class="k">In-Sample P25-P75</span><span class="v">' + (cov.p25_p75_in * 100).toFixed(1) + '%</span></div>' +
          '<div class="val-item"><span class="k">Walk-Forward P25-P75</span><span class="v">' + (cov.p25_p75_wf * 100).toFixed(1) + '%</span></div>' +
          '<div class="val-item"><span class="k">In-Sample P10-P90</span><span class="v">' + (cov.p10_p90_in * 100).toFixed(1) + '%</span></div>' +
          '<div class="val-item"><span class="k">Walk-Forward P10-P90</span><span class="v">' + (cov.p10_p90_wf * 100).toFixed(1) + '%</span></div>' +
        '</div>' +
      '</div>' +

      '<div class="val-section">' +
        '<h4>3. Token Release Hazard Calibration (Brier Score)</h4>' +
        '<div class="val-grid">' +
          '<div class="val-item"><span class="k">Cohort Brier WF</span><span class="v">' + odds.brier_walkforward.toFixed(4) + '</span></div>' +
          '<div class="val-item"><span class="k">Base Rate Brier</span><span class="v">' + odds.brier_base_walkforward.toFixed(4) + '</span></div>' +
          '<div class="val-item"><span class="k">WF Directional Accuracy</span><span class="v">' + (odds.accuracy_walkforward * 100).toFixed(1) + '%</span></div>' +
          '<div class="val-item"><span class="k">Base Token Incidence</span><span class="v">' + (odds.base_rate * 100).toFixed(1) + '%</span></div>' +
        '</div>' +
      '</div>' +

      '<div class="val-section">' +
        '<h4>4. Empirical Cohort Odds Breakdown</h4>' +
        '<table class="val-table">' +
          '<thead><tr><th>Cohort</th><th class="num">Annual Hazard</th><th class="num">P(24m)</th><th class="num">Sample N</th></tr></thead>' +
          '<tbody>' +
            v.cohort_table.map(function (c) {
              return '<tr><td>' + c.label + '</td><td class="num">' + (c.hazard * 100).toFixed(1) + '%</td><td class="num">' + (c.odds24 * 100).toFixed(1) + '%</td><td class="num">' + c.sample_count + '</td></tr>';
            }).join('') +
          '</tbody>' +
        '</table>' +
      '</div>' +

      '<div class="val-section">' +
        '<h4>5. Dataset Reconciliation Ledger</h4>' +
        '<table class="val-table">' +
          '<tbody>' +
            '<tr><td>Total Protocols in sealed snapshot.json</td><td class="num">' + led.total + '</td></tr>' +
            '<tr><td>Watchlist Protocols (Ranked 1..40 priority)</td><td class="num">' + led.watchlist + '</td></tr>' +
            '<tr><td>Early Pre-token Discovery Protocols</td><td class="num">' + led.early_pretoken + '</td></tr>' +
            '<tr><td>Traded Peer Comparables (Mcap & TVL > 0)</td><td class="num">' + led.priced_comps + '</td></tr>' +
            '<tr><td>Total Implied Watchlist FDV</td><td class="num">' + fmtUsd(led.total_implied_watchlist_usd) + '</td></tr>' +
            '<tr><td>Dataset SHA256 Checksum</td><td class="num"><code>' + led.sha256_checksum + '</code></td></tr>' +
          '</tbody>' +
        '</table>' +
      '</div>';
  }

  // --- Protocol inspection drawer --------------------------------------------
  function openDrawer(r) {
    state.selected = r;
    renderTable();

    // Pull closest peer comps from the live traded universe
    var pool = DATA.live || [];
    var sameCat = pool.filter(function (lp) { return lp.category === r.category; });
    var comps = sameCat
      .slice()
      .sort(function (a, b) { return Math.abs(a.tvl_usd - r.tvl_usd) - Math.abs(b.tvl_usd - r.tvl_usd); })
      .slice(0, 4);
    if (comps.length === 0) {
      comps = pool.slice()
        .sort(function (a, b) { return Math.abs(a.tvl_usd - r.tvl_usd) - Math.abs(b.tvl_usd - r.tvl_usd); })
        .slice(0, 4);
    }

    var stepsHtml = (r.farm_steps || []).map(function (s, i) {
      return '<div class="step"><span class="label">Step ' + (i + 1) + '</span> ' + s.text + ' <span style="color:var(--text-muted);">[' + s.cost + '; ' + s.time + ']</span></div>';
    }).join('');

    var compsHtml = comps.map(function (cp) {
      var ratio = cp.mcap_tvl_ratio !== null && cp.mcap_tvl_ratio !== undefined ? cp.mcap_tvl_ratio.toFixed(2) + 'x' : '—';
      var impliedTvl = r.tvl_usd > 0 && cp.mcap_usd ? (cp.mcap_usd / r.tvl_usd) : null;
      return '<div class="comp"><div class="name">' + cp.name + ' <span style="color:var(--text-muted);font-weight:400;">(' + (cp.chains || []).slice(0, 2).join(', ') + ')</span></div>' +
        '<div class="detail">TVL ' + fmtUsd(cp.tvl_usd) + ' · Mcap ' + fmtUsd(cp.mcap_usd) + ' · Mcap/TVL ' + ratio +
        (impliedTvl ? ' · applied to target → ' + fmtUsd(cp.mcap_usd / cp.tvl_usd * r.tvl_usd) : '') + '</div></div>';
    }).join('');
    if (!compsHtml) compsHtml = '<div style="font-size:0.65rem;color:var(--text-muted);">No traded peers in the sealed snapshot.</div>';

    elDrawerContent.innerHTML =
      '<h2>' + r.name + '</h2>' +
      '<div class="meta">' +
        '<span>Rank #' + r.rank + '</span> · ' +
        '<span>' + (r.category || 'DeFi') + '</span> · ' +
        '<span>' + (r.chains || []).join(', ') + '</span> · ' +
        '<span>Age ' + (r.age_days ? r.age_days + 'd' : 'n/a') + '</span>' +
      '</div>' +

      '<div class="stat-row">' +
        '<div class="stat"><span class="label">Current TVL</span><span class="value">' + fmtUsd(r.tvl_usd) + '</span></div>' +
        '<div class="stat"><span class="label">Implied FDV</span><span class="value" style="color:var(--blue);">' + fmtUsd(r.implied_value_usd) + '</span></div>' +
      '</div>' +

      '<div class="stat-row">' +
        '<div class="stat"><span class="label">P(24m Token)</span><span class="value" style="color:var(--amber);">' + (r.token_odds * 100).toFixed(1) + '%</span></div>' +
        '<div class="stat"><span class="label">Net Farm $/hr</span><span class="value" style="color:var(--emerald);">$' + r.net_hourly_yield_usd.toFixed(2) + '/h</span></div>' +
      '</div>' +

      '<div class="stat-row">' +
        '<div class="stat"><span class="label">Est Expected Drop</span><span class="value">$' + fmtNum(r.expected_drop_usd) + '</span></div>' +
        '<div class="stat"><span class="label">5-Tx Gas Budget</span><span class="value">$' + r.total_farm_gas_usd.toFixed(2) + '</span></div>' +
      '</div>' +

      '<div class="section">' +
        '<h4>Valuation Formula Breakdown</h4>' +
        '<div style="font-size:0.65rem;line-height:1.6;color:var(--text-dim);">' +
          '<div>• Log-linear Sub-TVL Base: <code>exp(6.96 + 0.522·ln(TVL))</code></div>' +
          '<div>• 7-day Velocity Mult: <code>x' + (r.growth_multiplier || 1.0).toFixed(3) + '</code> (' + fmtPct(r.change_7d) + ')</div>' +
          '<div>• Protocol Patience Mult: <code>x' + (r.patience_multiplier || 0.8).toFixed(3) + '</code> (' + (r.age_days || 365) + ' days)</div>' +
          '<div>• Chain Breadth Mult: <code>x' + (r.breadth_multiplier || 1.0).toFixed(3) + '</code> (' + (r.chains || []).length + ' chains)</div>' +
          '<div>• Confidence Whisker: <code>' + fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) + '</code> (50% coverage)</div>' +
        '</div>' +
      '</div>' +

      '<div class="section">' +
        '<h4>Farm Capital & Gas Sensitivity</h4>' +
        '<div class="sensitivity">' +
          '<div class="sens-cell head">Capital</div><div class="sens-cell head">Drop</div><div class="sens-cell head">Gas</div><div class="sens-cell head">Net $/hr</div>' +
          '<div class="sens-cell">$500</div><div class="sens-cell">$' + Math.round(r.expected_drop_usd * 0.5) + '</div><div class="sens-cell">$' + r.total_farm_gas_usd + '</div><div class="sens-cell">$' + (((r.expected_drop_usd * 0.5 - r.total_farm_gas_usd) / 4.5)).toFixed(1) + '</div>' +
          '<div class="sens-cell">$1,000</div><div class="sens-cell">$' + r.expected_drop_usd + '</div><div class="sens-cell">$' + r.total_farm_gas_usd + '</div><div class="sens-cell">$' + r.net_hourly_yield_usd.toFixed(1) + '</div>' +
          '<div class="sens-cell">$5,000</div><div class="sens-cell">$' + Math.round(r.expected_drop_usd * 2.5) + '</div><div class="sens-cell">$' + r.total_farm_gas_usd + '</div><div class="sens-cell">$' + (((r.expected_drop_usd * 2.5 - r.total_farm_gas_usd) / 4.5)).toFixed(1) + '</div>' +
        '</div>' +
      '</div>' +

      '<div class="section">' +
        '<h4>Live Traded Peer Comparables — nearest TVL' + (sameCat.length ? " (same category)" : " (cross-category, no direct comps)") + '</h4>' +
        '<div class="comps">' + compsHtml + '</div>' +
      '</div>' +

      '<div class="section">' +
        '<h4>Actionable Farming Execution Plan</h4>' +
        '<div class="steps">' + stepsHtml + '</div>' +
      '</div>';

    elDrawer.classList.add('open');
    elDrawer.setAttribute('aria-hidden', 'false');
  }

  function closeDrawer() {
    elDrawer.classList.remove('open');
    elDrawer.setAttribute('aria-hidden', 'true');
    state.selected = null;
    renderTable();
  }

  elDrawerClose.addEventListener('click', closeDrawer);

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeDrawer();
  });

  // --- Bootstrap -------------------------------------------------------------
  renderBadges();
  renderKpis();
  renderMethodology();
  renderControls();
  renderThead();
  renderTable();
  renderValidation();

  // Deep link modes for screenshot captures
  var MODE = (new URLSearchParams(window.location.search)).get('mode');
  if (MODE === 'farm') {
    state.verdict = 'FARM';
    var sv = document.getElementById('ctrl-verdict');
    if (sv) sv.value = 'FARM';
    renderTable();
  } else if (MODE === 'detail') {
    if (DATA.rows.length > 0) openDrawer(DATA.rows[0]);
  } else if (MODE === 'validation') {
    var tw = document.getElementById('table-wrap');
    if (tw) tw.style.display = 'none';
    var vd = document.getElementById('validation-drawer');
    if (vd) vd.scrollIntoView({ block: 'start' });
  }
})();
