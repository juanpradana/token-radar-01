/* TOKEN RADAR — dependency-free SVG charts, no build step */
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  var C = {
    mint: "#22d3a5",
    mintDim: "#16a37f",
    amber: "#f6c453",
    rose: "#f2557a",
    violet: "#8b7bf7",
    grid: "#1e2634",
    axis: "#2a3546",
    ink: "#a7b2c4",
    ink3: "#6b7789"
  };
  function el(name, attrs) {
    var node = document.createElementNS(NS, name);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k) && attrs[k] !== null && attrs[k] !== undefined) {
          node.setAttribute(k, String(attrs[k]));
        }
      }
    }
    return node;
  }
  function svgRoot(width, height, label) {
    var svg = el("svg", {
      viewBox: "0 0 " + width + " " + height,
      width: "100%",
      height: height,
      role: "img",
      "aria-label": label,
      preserveAspectRatio: "xMidYMid meet"
    });
    svg.style.display = "block";
    return svg;
  }
  function text(x, y, value, opts) {
    opts = opts || {};
    var t = el("text", {
      x: x,
      y: y,
      fill: opts.fill || C.ink,
      "font-size": opts.size || 10,
      "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
      "text-anchor": opts.anchor || "start",
      "dominant-baseline": opts.baseline || "auto",
      opacity: opts.opacity === undefined ? 1 : opts.opacity
    });
    t.textContent = value;
    return t;
  }
  function money(value) {
    if (value === null || value === undefined || !isFinite(value)) return "—";
    var abs = Math.abs(value);
    if (abs >= 1e12) return "$" + (value / 1e12).toFixed(2) + "T";
    if (abs >= 1e9) return "$" + (value / 1e9).toFixed(2) + "B";
    if (abs >= 1e6) return "$" + (value / 1e6).toFixed(1) + "M";
    if (abs >= 1e3) return "$" + (value / 1e3).toFixed(1) + "K";
    return "$" + Math.round(value);
  }
  function compact(value) {
    if (value === null || value === undefined || !isFinite(value)) return "—";
    var abs = Math.abs(value);
    if (abs >= 1e9) return (value / 1e9).toFixed(1) + "B";
    if (abs >= 1e6) return (value / 1e6).toFixed(1) + "M";
    if (abs >= 1e4) return (value / 1e3).toFixed(0) + "K";
    return String(Math.round(value));
  }
  function niceMax(value) {
    if (!isFinite(value) || value <= 0) return 1;
    var exp = Math.floor(Math.log10(value));
    var base = Math.pow(10, exp);
    var scaled = value / base;
    var step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
    return step * base;
  }

  /* Histogram of implied value on a log10 axis, stacked by verdict. */
  function histogram(host, rows) {
    host.innerHTML = "";
    if (!rows.length) {
      host.textContent = "No rows to chart.";
      return;
    }
    var W = 560;
    var H = 210;
    var pad = { l: 46, r: 12, t: 12, b: 34 };
    var innerW = W - pad.l - pad.r;
    var innerH = H - pad.t - pad.b;
    var values = [];
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i].implied_value_usd;
      if (isFinite(v) && v > 0) values.push(v);
    }
    if (!values.length) {
      host.textContent = "No positive implied values.";
      return;
    }
    var lo = Math.log10(Math.min.apply(null, values));
    var hi = Math.log10(Math.max.apply(null, values));
    if (!(hi > lo)) hi = lo + 0.5;
    var bins = 18;
    var width = (hi - lo) / bins;
    var buckets = [];
    for (var b = 0; b < bins; b++) buckets.push({ FARM: 0, WATCH: 0, SKIP: 0 });
    for (var k = 0; k < values.length; k++) {
      var idx = Math.floor((Math.log10(values[k]) - lo) / width);
      if (idx < 0) idx = 0;
      if (idx >= bins) idx = bins - 1;
      var verdict = rows[k].verdict === "FARM" || rows[k].verdict === "WATCH" ? rows[k].verdict : "SKIP";
      buckets[idx][verdict] += 1;
    }
    var peak = 1;
    for (var p = 0; p < bins; p++) {
      var total = buckets[p].FARM + buckets[p].WATCH + buckets[p].SKIP;
      if (total > peak) peak = total;
    }
    var svg = svgRoot(W, H, "Distribution of implied value across the board");
    for (var g = 0; g <= 3; g++) {
      var gy = pad.t + innerH * (g / 3);
      svg.appendChild(el("line", { x1: pad.l, y1: gy, x2: W - pad.r, y2: gy, stroke: C.grid, "stroke-width": 1 }));
      svg.appendChild(text(pad.l - 8, gy + 3, Math.round(peak * (1 - g / 3)), { anchor: "end", fill: C.ink3 }));
    }
    var bw = innerW / bins;
    var order = ["FARM", "WATCH", "SKIP"];
    var colors = { FARM: C.mint, WATCH: C.amber, SKIP: C.rose };
    for (var q = 0; q < bins; q++) {
      var x = pad.l + q * bw;
      var yCursor = pad.t + innerH;
      for (var o = 0; o < order.length; o++) {
        var key = order[o];
        var count = buckets[q][key];
        if (!count) continue;
        var bh = (count / peak) * innerH;
        yCursor -= bh;
        var rect = el("rect", {
          x: x + 0.6,
          y: yCursor,
          width: Math.max(1, bw - 1.2),
          height: Math.max(0.8, bh),
          fill: colors[key],
          opacity: 0.86
        });
        var tip = el("title");
        tip.textContent = key + ": " + count + " rows near " + money(Math.pow(10, lo + (q + 0.5) * width));
        rect.appendChild(tip);
        svg.appendChild(rect);
      }
    }
    svg.appendChild(el("line", { x1: pad.l, y1: pad.t + innerH, x2: W - pad.r, y2: pad.t + innerH, stroke: C.axis }));
    for (var tick = 0; tick <= 4; tick++) {
      var frac = tick / 4;
      var tx = pad.l + innerW * frac;
      var value = Math.pow(10, lo + (hi - lo) * frac);
      svg.appendChild(text(tx, H - pad.b + 16, money(value), { anchor: "middle", fill: C.ink3 }));
    }
    svg.appendChild(text(pad.l, H - 4, "implied value, log scale", { fill: C.ink3 }));
    host.appendChild(svg);
    var legend = document.createElement("div");
    legend.style.cssText = "display:flex;gap:14px;font-size:10px;color:#7d8899;margin-top:6px;font-family:ui-monospace,monospace";
    for (var L = 0; L < order.length; L++) {
      var item = document.createElement("span");
      item.innerHTML = '<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:' +
        colors[order[L]] + ';margin-right:5px"></span>' + order[L];
      legend.appendChild(item);
    }
    host.appendChild(legend);
  }

  /* Scatter of TVL against implied value, both log10, with the TVL parity line. */
  function scatter(host, rows) {
    host.innerHTML = "";
    var pts = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (isFinite(r.tvl_usd) && r.tvl_usd > 0 && isFinite(r.implied_value_usd) && r.implied_value_usd > 0) {
        pts.push(r);
      }
    }
    if (!pts.length) {
      host.textContent = "Not enough priced rows.";
      return;
    }
    var W = 560;
    var H = 210;
    var pad = { l: 48, r: 12, t: 12, b: 34 };
    var innerW = W - pad.l - pad.r;
    var innerH = H - pad.t - pad.b;
    var xs = [];
    var ys = [];
    for (var k = 0; k < pts.length; k++) {
      xs.push(pts[k].tvl_usd);
      ys.push(pts[k].implied_value_usd);
    }
    var x0 = Math.log10(Math.min.apply(null, xs));
    var x1 = Math.log10(Math.max.apply(null, xs));
    var y0 = Math.log10(Math.min.apply(null, ys));
    var y1 = Math.log10(Math.max.apply(null, ys));
    if (!(x1 > x0)) x1 = x0 + 1;
    if (!(y1 > y0)) y1 = y0 + 1;
    var span = Math.max(x1 - x0, y1 - y0);
    var sx = function (v) { return pad.l + ((Math.log10(v) - x0) / span) * innerW; };
    var sy = function (v) { return pad.t + innerH - ((Math.log10(v) - y0) / span) * innerH; };
    var svg = svgRoot(W, H, "TVL against implied value");
    for (var g = 0; g <= 4; g++) {
      var gy = pad.t + innerH * (g / 4);
      svg.appendChild(el("line", { x1: pad.l, y1: gy, x2: W - pad.r, y2: gy, stroke: C.grid }));
      var gx = pad.l + innerW * (g / 4);
      svg.appendChild(el("line", { x1: gx, y1: pad.t, x2: gx, y2: pad.t + innerH, stroke: C.grid }));
    }
    svg.appendChild(el("line", {
      x1: pad.l,
      y1: pad.t + innerH,
      x2: sx(Math.pow(10, x0 + span)),
      y2: sy(Math.pow(10, x0 + span)),
      stroke: C.violet,
      "stroke-width": 1,
      "stroke-dasharray": "4 4",
      opacity: 0.7
    }));
    var colorOf = { FARM: C.mint, WATCH: C.amber, SKIP: C.rose };
    for (var p = 0; p < pts.length; p++) {
      var row = pts[p];
      var verdict = colorOf[row.verdict] ? row.verdict : "SKIP";
      var cx = sx(row.tvl_usd);
      var cy = sy(row.implied_value_usd);
      var dot = el("circle", {
        cx: cx,
        cy: cy,
        r: row.is_watchlist ? 4 : 2.6,
        fill: colorOf[verdict],
        opacity: row.is_watchlist ? 0.95 : 0.55,
        stroke: row.is_watchlist ? "#04120d" : "none",
        "stroke-width": row.is_watchlist ? 1 : 0
      });
      var tip = el("title");
      tip.textContent = row.name + " · TVL " + money(row.tvl_usd) + " · implied " + money(row.implied_value_usd) + " · " + row.verdict;
      dot.appendChild(tip);
      svg.appendChild(dot);
    }
    svg.appendChild(el("line", { x1: pad.l, y1: pad.t + innerH, x2: W - pad.r, y2: pad.t + innerH, stroke: C.axis }));
    svg.appendChild(el("line", { x1: pad.l, y1: pad.t, x2: pad.l, y2: pad.t + innerH, stroke: C.axis }));
    for (var t = 0; t <= 3; t++) {
      var f = t / 3;
      svg.appendChild(text(pad.l + innerW * f, H - pad.b + 16, money(Math.pow(10, x0 + span * f)), { anchor: "middle", fill: C.ink3 }));
      svg.appendChild(text(pad.l - 8, pad.t + innerH - innerH * f + 3, money(Math.pow(10, y0 + span * f)), { anchor: "end", fill: C.ink3 }));
    }
    svg.appendChild(text(pad.l, H - 4, "TVL across, implied value up", { fill: C.ink3 }));
    host.appendChild(svg);
  }

  /* Bars of 24-month launch odds by age cohort. */
  function cohortBars(host, table) {
    host.innerHTML = "";
    if (!table || !table.length) {
      host.textContent = "No cohort table.";
      return;
    }
    var W = 560;
    var H = 150;
    var pad = { l: 48, r: 12, t: 14, b: 36 };
    var innerW = W - pad.l - pad.r;
    var innerH = H - pad.t - pad.b;
    var maxOdds = 0;
    for (var i = 0; i < table.length; i++) {
      var v = table[i].odds_24m === undefined ? table[i].odds : table[i].odds_24m;
      if (isFinite(v) && v > maxOdds) maxOdds = v;
    }
    if (!(maxOdds > 0)) maxOdds = 1;
    var peak = niceMax(maxOdds);
    var svg = svgRoot(W, H, "24-month launch odds by age cohort");
    var slot = innerW / table.length;
    for (var c = 0; c < table.length; c++) {
      var entry = table[c];
      var odds = entry.odds_24m === undefined ? entry.odds : entry.odds_24m;
      if (!isFinite(odds)) odds = 0;
      var bh = (odds / peak) * innerH;
      var x = pad.l + c * slot + slot * 0.18;
      var bw = slot * 0.64;
      var rect = el("rect", {
        x: x,
        y: pad.t + innerH - bh,
        width: bw,
        height: Math.max(0.8, bh),
        rx: 3,
        fill: C.mint,
        opacity: 0.35 + 0.6 * (odds / peak)
      });
      var tip = el("title");
      tip.textContent = (entry.cohort || entry.label) + ": " + (odds * 100).toFixed(1) + "% within 24 months";
      rect.appendChild(tip);
      svg.appendChild(rect);
      svg.appendChild(text(x + bw / 2, pad.t + innerH - bh - 4, (odds * 100).toFixed(0) + "%", { anchor: "middle", fill: C.ink, size: 9 }));
      svg.appendChild(text(x + bw / 2, pad.t + innerH + 14, entry.cohort || entry.label || "", { anchor: "middle", fill: C.ink3, size: 9 }));
    }
    svg.appendChild(el("line", { x1: pad.l, y1: pad.t + innerH, x2: W - pad.r, y2: pad.t + innerH, stroke: C.axis }));
    host.appendChild(svg);
  }

  /* Inline sparkline of the implied-low .. implied-high band. */
  function sparkline(host, row) {
    host.innerHTML = "";
    var low = row.implied_low_usd;
    var high = row.implied_high_usd;
    var mid = row.implied_value_usd;
    if (!isFinite(low) || !isFinite(high) || !(high > 0)) return;
    var W = 92;
    var H = 16;
    var svg = svgRoot(W, H, "implied value band");
    var lo = Math.max(1, Math.min(low, mid));
    var hi = Math.max(high, mid);
    var scale = function (v) { return 3 + ((v - lo) / (hi - lo || 1)) * (W - 6); };
    svg.appendChild(el("line", { x1: scale(lo), y1: H / 2, x2: scale(hi), y2: H / 2, stroke: C.axis, "stroke-width": 4, "stroke-linecap": "round" }));
    svg.appendChild(el("line", { x1: scale(lo), y1: H / 2, x2: scale(mid), y2: H / 2, stroke: C.mint, "stroke-width": 4, "stroke-linecap": "round", opacity: 0.75 }));
    svg.appendChild(el("circle", { cx: scale(mid), cy: H / 2, r: 3, fill: C.mint }));
    host.appendChild(svg);
  }

  window.RADARCHART = {
    histogram: histogram,
    scatter: scatter,
    cohortBars: cohortBars,
    sparkline: sparkline,
    money: money,
    compact: compact
  };
})();
