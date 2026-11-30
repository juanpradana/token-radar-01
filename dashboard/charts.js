// Token Radar Charts — SVG micro-visualizations for the dashboard
// Pure functions, no dependencies, browser-compatible.

window.RadarCharts = (() => {
  "use strict";

  const NS = "http://www.w3.org/2000/svg";

  // Sparkline: small inline line chart
  function sparkline(values, { width = 120, height = 28, color = "#4fc3f7", area = true } = {}) {
    if (!values || values.length < 2) return '<span class="dim">—</span>';
    const min = Math.min(...values), max = Math.max(...values);
    const range = max - min || 1;
    const stepX = width / (values.length - 1);
    let path = `M 0 ${height - (values[0] - min) / range * height}`;
    for (let i = 1; i < values.length; i++) {
      const x = i * stepX;
      const y = height - (values[i] - min) / range * height;
      path += ` L ${x} ${y}`;
    }
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.classList.add("sparkline");
    if (area) {
      const areaPath = document.createElementNS(NS, "path");
      areaPath.setAttribute("d", path + ` L ${width} ${height} L 0 ${height} Z`);
      areaPath.setAttribute("fill", color + "22");
      svg.appendChild(areaPath);
    }
    const line = document.createElementNS(NS, "path");
    line.setAttribute("d", path);
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", "1.5");
    line.setAttribute("fill", "none");
    line.setAttribute("stroke-linecap", "round");
    line.setAttribute("stroke-linejoin", "round");
    svg.appendChild(line);
    return svg.outerHTML;
  }

  // Horizontal bar meter (0-1 or percent)
  function barMeter(pct, { width = 160, height = 10, color = "#4fc3f7", bg = "#1e293b", label = "" } = {}) {
    const clamped = Math.max(0, Math.min(1, pct));
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.classList.add("bar-meter");
    const bgRect = document.createElementNS(NS, "rect");
    bgRect.setAttribute("width", width);
    bgRect.setAttribute("height", height);
    bgRect.setAttribute("rx", height/2);
    bgRect.setAttribute("fill", bg);
    svg.appendChild(bgRect);
    const fgRect = document.createElementNS(NS, "rect");
    fgRect.setAttribute("width", clamped * width);
    fgRect.setAttribute("height", height);
    fgRect.setAttribute("rx", height/2);
    fgRect.setAttribute("fill", color);
    svg.appendChild(fgRect);
    if (label) {
      const text = document.createElementNS(NS, "text");
      text.setAttribute("x", width + 6);
      text.setAttribute("y", height * 0.7);
      text.setAttribute("font-size", "10");
      text.setAttribute("fill", "#94a3b8");
      text.textContent = label;
      svg.appendChild(text);
    }
    return svg.outerHTML;
  }

  // Circular gauge (0-1)
  function gauge(pct, { size = 48, strokeWidth = 4, color = "#4fc3f7", bg = "#1e293b" } = {}) {
    const clamped = Math.max(0, Math.min(1, pct));
    const r = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * r;
    const offset = circumference * (1 - clamped);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.classList.add("gauge");
    const bgCircle = document.createElementNS(NS, "circle");
    bgCircle.setAttribute("cx", size/2);
    bgCircle.setAttribute("cy", size/2);
    bgCircle.setAttribute("r", r);
    bgCircle.setAttribute("stroke", bg);
    bgCircle.setAttribute("stroke-width", strokeWidth);
    bgCircle.setAttribute("fill", "none");
    svg.appendChild(bgCircle);
    const fgCircle = document.createElementNS(NS, "circle");
    fgCircle.setAttribute("cx", size/2);
    fgCircle.setAttribute("cy", size/2);
    fgCircle.setAttribute("r", r);
    fgCircle.setAttribute("stroke", color);
    fgCircle.setAttribute("stroke-width", strokeWidth);
    fgCircle.setAttribute("fill", "none");
    fgCircle.setAttribute("stroke-dasharray", circumference);
    fgCircle.setAttribute("stroke-dashoffset", offset);
    fgCircle.setAttribute("transform", `rotate(-90 ${size/2} ${size/2})`);
    svg.appendChild(fgCircle);
    return svg.outerHTML;
  }

  // Histogram (simple bar chart)
  function histogram(bins, { width = 200, height = 60, color = "#4fc3f7", maxBars = 20 } = {}) {
    if (!bins || bins.length === 0) return '<span class="dim">—</span>';
    const data = bins.slice(0, maxBars);
    const maxVal = Math.max(...data.map(b => b[1])) || 1;
    const barW = width / data.length * 0.8;
    const gap = width / data.length * 0.2;
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.classList.add("histogram");
    data.forEach((b, i) => {
      const x = i * (barW + gap);
      const h = (b[1] / maxVal) * (height - 4);
      const rect = document.createElementNS(NS, "rect");
      rect.setAttribute("x", x);
      rect.setAttribute("y", height - h);
      rect.setAttribute("width", barW);
      rect.setAttribute("height", h);
      rect.setAttribute("fill", color);
      rect.setAttribute("rx", 1);
      svg.appendChild(rect);
    });
    return svg.outerHTML;
  }

  // Verdict badge with colored dot
  function verdictBadge(verdict) {
    const map = { FARM: {cls:"ok",dot:"#22c55e",txt:"FARM"}, MARGINAL:{cls:"warn",dot:"#f59e0b",txt:"MARGINAL"}, SKIP:{cls:"bad",dot:"#ef4444",txt:"SKIP"} };
    const v = map[verdict] || map.SKIP;
    return `<span class="verdict-badge ${v.cls}"><span class="verdict-dot" style="background:${v.dot}"></span>${v.txt}</span>`;
  }

  // Tooltip helper (attached via data-tooltip)
  function initTooltips() {
    const style = document.createElement("style");
    style.textContent = `
      [data-tooltip]{position:relative;cursor:help}
      [data-tooltip]::after{content:attr(data-tooltip);position:absolute;bottom:120%;left:50%;transform:translateX(-50%);
        background:#0f172a;color:#e2e8f0;padding:6px 10px;border-radius:4px;font-size:11px;white-space:nowrap;
        opacity:0;pointer-events:none;transition:opacity .15s;z-index:1000;border:1px solid #334155}
      [data-tooltip]:hover::after{opacity:1}
      [data-tooltip]::before{content:"";position:absolute;bottom:108%;left:50%;transform:translateX(-50%);
        border:5px solid transparent;border-top-color:#0f172a;opacity:0;transition:opacity .15s;z-index:999}
      [data-tooltip]:hover::before{opacity:1}
    `;
    document.head.appendChild(style);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initTooltips);
  } else {
    initTooltips();
  }

  return { sparkline, barMeter, gauge, histogram, verdictBadge };
})();