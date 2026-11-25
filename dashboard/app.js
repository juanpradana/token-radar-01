// Token Radar's plain dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a filterable table, a per-protocol detail drawer with the model's own
// inputs and the protocol's farm plan. No network: every byte it shows is in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null };
  // Sandbox starts from the snapshot's sealed model constants; sliders recompute the board in place.
  var sandbox = {
    peer_multiple: DATA.model.peer_multiple,
    growth_weight: DATA.model.growth_weight,
    growth_floor: DATA.model.growth_floor,
    growth_cap: DATA.model.growth_cap,
    maturity_floor: DATA.model.maturity_floor,
    maturity_range: DATA.model.maturity_range,
    maturity_days: DATA.model.maturity_days,
    unknown_age_days: DATA.model.unknown_age_days
  };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  // The model in one function: matches lib/model.ts radar-2 formula
  function impliedOf(row, model) {
    var rawGrowth = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    var growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
    var g = growthPct / 100;
    var growthMult = 1 + model.growth_weight * Math.tanh(g);
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var patienceMult =
      model.maturity_floor +
      (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var chainsCount = row.chains ? row.chains.length : 1;
    var breadthMult = 1 + 0.12 * Math.log1p(chainsCount);
    var base = row.tvl_usd * model.peer_multiple;
    return Math.max(1, Math.round(base * growthMult * patienceMult * breadthMult));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  var GAS_COST_USD = {
    ethereum: 12.0,
    base: 0.03,
    arbitrum: 0.08,
    optimism: 0.06,
    polygon: 0.01,
    avalanche: 0.15,
    bsc: 0.03,
    fantom: 0.01,
    linea: 0.2,
    scroll: 0.1,
    mantle: 0.04,
    solana: 0.002,
    tron: 1.0,
    celo: 0.01,
    gnosis: 0.01
  };

  function chainOf(p) {
    return p.chains && p.chains.length > 0 ? p.chains[0].toLowerCase() : 'ethereum';
  }
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 500;
    if (p.tvl_usd >= 1e9) return 300;
    if (p.tvl_usd >= 1e8) return 200;
    if (p.tvl_usd >= 5e7) return 150;
    return 100;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    var gas = GAS_COST_USD[chain] || 0.05;
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0)
      return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' via its app and keep the shares. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('rwa') >= 0)
      return 'Mint $' + capital + " of " + name + "'s yield asset on " + chain + ' via the app UI and hold it. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0)
      return 'Supply $' + capital + ' USDC to ' + name + ' on ' + chain + ' and keep the position open. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0)
      return 'Provide $' + capital + ' liquidity to ' + name + "'s core pool on " + chain + ' via the app. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('bridge') >= 0)
      return 'Bridge $' + capital + ' USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0)
      return 'Stake $' + capital + " of the chain's staking asset through " + name + ' and keep the receipt. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0)
      return 'Deposit $' + capital + ' USDC as margin on ' + name + ' and open one small hedge. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('prediction') >= 0)
      return 'Fund $' + capital + ' and place one market position on ' + name + '. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('stable') >= 0)
      return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '. Gas: $' + gas.toFixed(2) + '.';
    if (c.indexOf('insurance') >= 0)
      return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy. Gas: $' + gas.toFixed(2) + '.';
    return 'Deposit $' + capital + ' USDC into ' + name + ' on ' + chain + ' and keep the position open. Gas: $' + gas.toFixed(2) + '.';
  }
  function qualifyFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0)
      return "A qualifying deposit is a balance held in one of " + p.name + "'s curated vaults for a full week";
    if (c.indexOf('rwa') >= 0)
      return 'A qualifying position is a minted RWA balance plus at least one on-chain transfer of it';
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0)
      return 'A qualifying position is a supply balance plus one borrow or repay on ' + p.name;
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0)
      return 'A qualifying position is an LP position held through at least two weekly snapshots';
    if (c.indexOf('bridge') >= 0)
      return 'A qualifying route is a bridge transfer in each direction, not a single one-way hop';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0)
      return 'A qualifying stake is a balance held through one full reward epoch';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0)
      return 'A qualifying position is margin posted plus at least one settled trade';
    if (c.indexOf('prediction') >= 0)
      return 'A qualifying position is a resolved market position, win or lose';
    if (c.indexOf('stable') >= 0)
      return 'A qualifying position is a minted or deposited stable balance held for a week';
    if (c.indexOf('insurance') >= 0)
      return 'A qualifying policy is cover bought and held for its full term';
    return 'A qualifying position is a balance held for a full week with one further action on it';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var gas = GAS_COST_USD[chain] || 0.05;
    var totalGas = gas * 5;
    var efficiency = p.tvl_usd > 0 ? p.implied_value_usd / p.tvl_usd : 0;
    var ageDesc = p.age_days === null ? 'young' : p.age_days < 365 ? 'young' : 'mature';
    return [
      {
        text: 'Fund a fresh wallet with about ' + fmtUsd(capital + 5) + ' and keep its seed phrase offline; never farm from the wallet that holds your savings.',
        cost: 'about ' + fmtUsd(totalGas) + ' of gas for the whole plan on ' + chain,
        time: '5 minutes to set up'
      },
      {
        text: actionFor(p, capital, chain),
        cost: fmtUsd(capital) + ' of capital plus ' + fmtUsd(gas) + ' of gas for this transaction',
        time: '15 minutes including the bridge or swap'
      },
      {
        text: 'Make one further qualifying action each week on ' + chain + ': ' + qualifyFor(p) + '.',
        cost: fmtUsd(gas) + ' of gas per weekly action, ~' + fmtUsd(gas * 4) + ' a month',
        time: '10 minutes a week'
      },
      {
        text: 'Hold the position for at least ' + hold + ' days so the activity spans more than one snapshot; a protocol this ' + ageDesc + ' rewards consistency over size.',
        cost: fmtUsd(capital) + ' stays locked in the position',
        time: hold + ' days of holding'
      },
      {
        text: "Before withdrawing, open " + p.name + "'s own site and confirm any points or rewards page there; claim only from a link the protocol publishes itself.",
        cost: 'no fee to check, and never pay to claim',
        time: '10 minutes'
      },
      {
        text: 'Log the wallet, every tx hash, gas spent and the exit date; against this board\'s ' + fmtUsd(p.implied_value_usd) + ' implied value the plan costs about ' + fmtUsd(totalGas + gas * 4) + ' in gas, or ' + (efficiency * 100).toFixed(2) + '% of TVL.',
        cost: 'nothing but the log',
        time: '5 minutes'
      }
    ].map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' peer-calibrated model' })
      )
    );
  }

  function lede() {
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + DATA.early_size + ' pre-token protocols below that floor. Implied value is peer-calibrated: peerMultiple = ' + (DATA.model.peer_multiple * 100).toFixed(2) + '% of TVL.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token peers calibrated' }), el('b', { text: String(DATA.live_size) }))
      )
    );
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { state.category = select.value; writeHash(); render(); });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token (' + DATA.board_size + ')', onclick: function () { state.tab = 'pre-token'; render(); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live peers (' + DATA.live.length + ')', onclick: function () { state.tab = 'live'; render(); } });

    var chips = el('div', { class: 'chips' },
      categories.map(function (c) {
        return el('button', {
          class: 'chip' + (state.category === c ? ' active' : ''),
          'aria-pressed': state.category === c ? 'true' : 'false',
          text: c,
          onclick: function () { state.category = c === state.category ? 'all' : c; writeHash(); render(); }
        });
      })
    );

    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select, chips),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'View' }), el('div', { class: 'tabs' }, pre, live)),
      el('span', { class: 'count', text: state.tab === 'pre-token' ? rows().length + ' rows shown' : DATA.live.length + ' live-token protocols' })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; writeHash(); render(); } })
      ));
    }
    var max = list[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('span', { class: 'status', text: 'pre-token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model derivation and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Status' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      var ratio = r.mcap_tvl_ratio !== null ? r.mcap_tvl_ratio.toFixed(3) + 'x' : 'n/a';
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: ratio }),
        el('td', null, el('span', { class: 'status', text: 'peer calibrated' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Live-token peers: market cap / TVL ratio establishes the peerMultiple (' + (DATA.model.peer_multiple * 100).toFixed(2) + '%). They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Mcap/TVL' }), el('th', { scope: 'col', text: 'Role' }))),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var m = DATA.model;
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed (' + DATA.model_version + ')' }),
      el('p', { class: 'sub', text: 'Every row is scored by the same peer-calibrated function of snapshot figures. No protocol is special-cased.' }),
      el('div', { class: 'formula' },
        'peerMultiple = median(mcap / tvl | tvl >= ' + fmtUsd(DATA.floor_usd) + ') = ' + (m.peer_multiple * 100).toFixed(3) + '%\n' +
        'growthMult   = 1 + 0.50 x tanh(clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100)\n' +
        'patienceMult = ' + m.maturity_floor + ' + ' + m.maturity_range + ' x min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + '\n' +
        'breadthMult  = 1 + 0.12 x ln(1 + chains.length)\n' +
        'implied      = round(tvl_usd x peerMultiple x growthMult x patienceMult x breadthMult)\n' +
        'range        = [0.72 x implied, 1.38 x implied]'
      ),
      el('p', { class: 'sub', text: 'TVL and 7d growth come directly from the snapshot. Age measures maturity with no token (fallback ' + m.unknown_age_days + 'd). Breadth rewards cross-chain security deployment.' })
    );
  }

  function scatterPlot() {
    var list = rows();
    var canvas = document.createElement('canvas');
    canvas.className = 'plot';
    canvas.width = 1000;
    canvas.height = 560;
    var ctx = canvas.getContext('2d');
    var pad = 56;
    var w = canvas.width - pad * 2;
    var h = canvas.height - pad * 2;
    var log10 = function (v) { return Math.log(v) / Math.LN10; };
    var pos = list.filter(function (r) { return r.tvl_usd > 0 && r.implied_value_usd > 0; });
    if (pos.length === 0) return el('div');
    var maxTvl = Math.max.apply(null, pos.map(function (r) { return r.tvl_usd; }));
    var maxImp = Math.max.apply(null, pos.map(function (r) { return r.implied_value_usd; }));
    var minTvl = Math.min.apply(null, pos.map(function (r) { return r.tvl_usd; }));
    var minImp = Math.min.apply(null, pos.map(function (r) { return r.implied_value_usd; }));
    var loX = log10(minTvl) - 0.25, hiX = log10(maxTvl) + 0.25;
    var loY = log10(minImp) - 0.25, hiY = log10(maxImp) + 0.25;
    function mapX(v) { return pad + (log10(v) - loX) / (hiX - loX) * w; }
    function mapY(v) { return canvas.height - pad - (log10(v) - loY) / (hiY - loY) * h; }

    ctx.fillStyle = '#fbfdfc';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#dbe5e0';
    ctx.lineWidth = 1;
    [1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10].forEach(function (t) {
      if (log10(t) >= loY && log10(t) <= hiY) {
        var y = mapY(t);
        ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(canvas.width - pad, y); ctx.stroke();
      }
      if (log10(t) >= loX && log10(t) <= hiX) {
        var x = mapX(t);
        ctx.beginPath(); ctx.moveTo(x, pad); ctx.lineTo(x, canvas.height - pad); ctx.stroke();
      }
    });
    ctx.fillStyle = '#5f6f67';
    ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    [1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10].forEach(function (t) {
      if (log10(t) >= loY && log10(t) <= hiY) ctx.fillText(fmtUsd(t), pad - 10, mapY(t) + 4);
    });
    ctx.textAlign = 'center';
    [1e5, 1e6, 1e7, 1e8, 1e9, 1e10].forEach(function (t) {
      if (log10(t) >= loX && log10(t) <= hiX) ctx.fillText(fmtUsd(t), mapX(t), canvas.height - pad + 22);
    });
    ctx.fillText('TVL (USD, log scale)', canvas.width / 2, canvas.height - 14);
    ctx.save();
    ctx.translate(16, canvas.height / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Implied value (USD, log scale)', 0, 0);
    ctx.restore();

    var watchSet = new Set(DATA.watchlist);
    pos.forEach(function (r) {
      var inWatch = watchSet.has(r.slug);
      ctx.beginPath();
      ctx.arc(mapX(r.tvl_usd), mapY(r.implied_value_usd), inWatch ? 5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = inWatch ? '#16211c' : '#0f7a5a';
      ctx.fill();
      if (state.selected === r.slug) {
        ctx.strokeStyle = '#c2571a';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    });

    return el('section', { class: 'scatterboard' },
      el('h2', { text: 'TVL vs implied value — one dot per pre-token protocol, filtered list only' }),
      canvas,
      el('div', { class: 'legend' },
        el('span', null, el('i', { class: 'watch' }), ' watchlist protocol'),
        el('span', null, el('i', {}), ' early radar (below floor)')
      )
    );
  }

  function sandboxPanel() {
    function makeSlider(id, label, min, max, step, fmt) {
      var output = el('output', { text: fmt(sandbox[id]) });
      var input = el('input', {
        type: 'range', id: id, min: min, max: max, step: step, value: sandbox[id],
        oninput: function () { sandbox[id] = +this.value; output.textContent = fmt(sandbox[id]); }
      });
      return el('div', { class: 'slider' }, el('label', { for: id, text: label }), input, output);
    }
    return el('section', { class: 'panel sandbox' },
      el('h2', { text: 'Sandbox — adjust the model and watch the board recompute' }),
      makeSlider('peer_multiple', 'Peer multiple (TVL to implied)', 0.01, 0.5, 0.001, function (v) { return (v * 100).toFixed(2) + '%'; }),
      makeSlider('growth_weight', 'Growth weight', 0, 1, 0.05, function (v) { return v.toFixed(2); }),
      makeSlider('growth_floor', 'Growth clamp floor', -100, 0, 5, function (v) { return v + '%'; }),
      makeSlider('growth_cap', 'Growth clamp cap', 0, 200, 5, function (v) { return v + '%'; }),
      makeSlider('maturity_floor', 'Patience floor', 0, 1, 0.05, function (v) { return v.toFixed(2); }),
      makeSlider('maturity_range', 'Patience range', 0, 1, 0.05, function (v) { return v.toFixed(2); }),
      makeSlider('maturity_days', 'Patience horizon (days)', 365, 3650, 30, function (v) { return v + 'd'; }),
      makeSlider('unknown_age_days', 'Unknown-age fallback (days)', 30, 730, 15, function (v) { return v + 'd'; }),
      el('p', { class: 'sub', text: 'Sliders change only this page. The sealed snapshot in board.json and data.js is untouched.' }),
      el('div', { class: 'sandbox-actions' },
        el('button', { class: 'button primary', type: 'button', text: 'Recompute board', onclick: function () { recomputeBoard(); } }),
        el('button', { class: 'button', type: 'button', text: 'Reset to snapshot', onclick: function () {
          sandbox.peer_multiple = DATA.model.peer_multiple;
          sandbox.growth_weight = DATA.model.growth_weight;
          sandbox.growth_floor = DATA.model.growth_floor;
          sandbox.growth_cap = DATA.model.growth_cap;
          sandbox.maturity_floor = DATA.model.maturity_floor;
          sandbox.maturity_range = DATA.model.maturity_range;
          sandbox.maturity_days = DATA.model.maturity_days;
          sandbox.unknown_age_days = DATA.model.unknown_age_days;
          recomputeBoard();
          toast('Reset to the sealed snapshot values');
        } })
      )
    );
  }

  function recomputeBoard() {
    if (!DATA._sealed) {
      DATA._sealed = DATA.rows.map(function (r) {
        return { slug: r.slug, implied_value_usd: r.implied_value_usd, implied_low_usd: r.implied_low_usd, implied_high_usd: r.implied_high_usd, growth_multiplier: r.growth_multiplier, patience_multiplier: r.patience_multiplier, breadth_multiplier: r.breadth_multiplier };
      });
    }
    var list = sortedRows(rows());
    DATA._sealed.forEach(function (s) {
      var r = list.filter(function (x) { return x.slug === s.slug; })[0];
      if (!r) return;
      r.implied_value_usd = impliedOf(r, sandbox);
      r.implied_low_usd = Math.max(1, Math.round(r.implied_value_usd * 0.72));
      r.implied_high_usd = Math.max(1, Math.round(r.implied_value_usd * 1.38));
      var rawGrowth = r.change_7d === null || r.change_7d === undefined ? 0 : r.change_7d;
      var gp = Math.min(sandbox.growth_cap, Math.max(sandbox.growth_floor, rawGrowth));
      r.growth_multiplier = +(1 + sandbox.growth_weight * Math.tanh(gp / 100)).toFixed(3);
      var age = r.age_days === null || r.age_days === undefined ? sandbox.unknown_age_days : r.age_days;
      r.patience_multiplier = +(sandbox.maturity_floor + (Math.min(Math.max(age, 0), sandbox.maturity_days) / sandbox.maturity_days) * sandbox.maturity_range).toFixed(3);
      r.breadth_multiplier = +(1 + 0.12 * Math.log1p(r.chains ? r.chains.length : 1)).toFixed(3);
    });
    toast('Board recomputed with the sandbox parameters');
    render();
  }

  function toast(msg) {
    var host = document.getElementById('toast');
    if (!host) return;
    host.textContent = '';
    host.appendChild(el('div', { class: 'toast', text: msg }));
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { host.textContent = ''; }, 2600);
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var steps = farmSteps(row);
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value derivation' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Peer multiple' }), el('b', { class: 'num', text: (DATA.model.peer_multiple * 100).toFixed(3) + '%' })),
        el('div', null, el('span', { text: 'Growth mult' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Patience mult' }), el('b', { class: 'num', text: String(row.patience_multiplier) })),
        el('div', null, el('span', { text: 'Breadth mult' }), el('b', { class: 'num', text: String(row.breadth_multiplier) })),
        el('div', null, el('span', { text: 'Implied value (mid)' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: 'Low-high range' }), el('b', { class: 'num', text: fmtUsd(row.implied_low_usd) + ' - ' + fmtUsd(row.implied_high_usd) }))
      ),
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': recomputed identically as ' + fmtUsd(impliedOf(row, DATA.model)) + (impliedOf(row, DATA.model) === row.implied_value_usd ? ' (exact board match).' : ' (diverged).') + ' Valuation estimate, not a market promise.' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') {
      shell.appendChild(modelPanel());
      shell.appendChild(scatterPlot());
      shell.appendChild(sandboxPanel());
    }
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();