/* Lightweight crisp SVG charts with interactive hover tooltips */
(function (global) {
  const PALETTE = [
    "#0d9488", "#f59e0b", "#ef4444", "#4f46e5", "#0284c7",
    "#ec4899", "#10b981", "#8b5cf6", "#f97316", "#64748b"
  ];

  function fmtINR(v) {
    const num = Number(v || 0);
    return (num < 0 ? "-₹" : "₹") + Math.abs(Math.round(num)).toLocaleString("en-IN");
  }

  function fmtShort(v) {
    const n = Math.abs(Number(v || 0));
    const sign = v < 0 ? "-" : "";
    if (n >= 100000) return sign + "₹" + (n / 100000).toFixed(1) + "L";
    if (n >= 1000) return sign + "₹" + (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
    return sign + "₹" + Math.round(n);
  }

  function getTooltip() {
    return document.getElementById("chartTooltip");
  }

  function showTip(evt, html) {
    const tip = getTooltip();
    if (!tip) return;
    tip.innerHTML = html;
    tip.style.display = "block";
    const x = Math.min(evt.clientX + 14, window.innerWidth - 270);
    const y = Math.min(evt.clientY - 12, window.innerHeight - 130);
    tip.style.left = x + "px";
    tip.style.top = Math.max(8, y) + "px";
  }

  function hideTip() {
    const tip = getTooltip();
    if (tip) tip.style.display = "none";
  }

  function renderEmpty(el, msg) {
    el.innerHTML = `<div class="empty-state" style="padding:36px 12px"><div style="font-size:13px">${msg}</div></div>`;
  }

  function escapeAttr(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function renderPnlBarChart(containerId, series) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!series || series.length === 0) {
      renderEmpty(el, "No monthly records in this date range yet.");
      return;
    }

    const width = Math.max(el.clientWidth || 560, 320);
    const height = 240;
    const pad = { top: 18, right: 16, bottom: 34, left: 56 };
    const cw = width - pad.left - pad.right;
    const ch = height - pad.top - pad.bottom;

    let maxVal = 0;
    let minVal = 0;
    series.forEach((d) => {
      maxVal = Math.max(maxVal, d.revenue, d.fuel, d.other_expense, d.profit);
      minVal = Math.min(minVal, d.profit, 0);
    });
    if (maxVal === 0 && minVal === 0) maxVal = 10000;
    const range = (maxVal - minVal) * 1.12 || 1000;
    const yMax = maxVal * 1.08;
    const yMin = minVal < 0 ? minVal * 1.12 : 0;
    const totalRange = yMax - yMin || 1;
    const yPos = (v) => pad.top + ((yMax - v) / totalRange) * ch;
    const zeroY = yPos(0);

    const ticks = 4;
    let gridSvg = "";
    for (let i = 0; i <= ticks; i++) {
      const val = yMin + (totalRange / ticks) * i;
      const y = yPos(val);
      gridSvg += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="${Math.abs(val) < 1 ? "" : "3,3"}" />`;
      gridSvg += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="#64748b">${fmtShort(val)}</text>`;
    }

    const groupW = cw / series.length;
    const innerW = Math.min(groupW * 0.78, 86);
    const barW = Math.max(6, (innerW - 9) / 4);

    let barsSvg = "";
    const fields = [
      { key: "revenue", color: "#0d9488", label: "Revenue" },
      { key: "fuel", color: "#f59e0b", label: "Fuel" },
      { key: "other_expense", color: "#ef4444", label: "Other Exp" },
      { key: "profit", color: "#4f46e5", label: "Net Profit" },
    ];

    series.forEach((d, idx) => {
      const gx = pad.left + idx * groupW + (groupW - (barW * 4 + 9)) / 2;
      const tipHtml = `
        <div style="font-weight:700;margin-bottom:4px;border-bottom:1px solid #334155;padding-bottom:3px">${escapeAttr(d.label)}</div>
        <div>Revenue: <strong>${fmtINR(d.revenue)}</strong></div>
        <div>Fuel: <strong>${fmtINR(d.fuel)}</strong></div>
        <div>Other Exp: <strong>${fmtINR(d.other_expense)}</strong></div>
        <div>Net Profit: <strong style="color:${d.profit >= 0 ? "#34d399" : "#f87171"}">${fmtINR(d.profit)}</strong></div>
        <div style="color:#94a3b8;margin-top:3px">${Number(d.km || 0).toLocaleString("en-IN")} trip km</div>
      `;
      barsSvg += `<g class="chart-hover-group" data-tip="${escapeAttr(tipHtml)}" style="cursor:pointer">`;
      barsSvg += `<rect x="${pad.left + idx * groupW}" y="${pad.top}" width="${groupW}" height="${ch}" fill="transparent" />`;
      fields.forEach((f, bi) => {
        const val = Number(d[f.key] || 0);
        const bx = gx + bi * (barW + 3);
        const y = val >= 0 ? yPos(val) : zeroY;
        const bh = Math.max(1.5, Math.abs(yPos(val) - zeroY));
        const col = f.key === "profit" && val < 0 ? "#e11d48" : f.color;
        barsSvg += `<rect x="${bx}" y="${y}" width="${barW}" height="${bh}" rx="3" fill="${col}" opacity="0.92" />`;
      });
      barsSvg += `<text x="${pad.left + idx * groupW + groupW / 2}" y="${height - 10}" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">${escapeAttr(d.label)}</text>`;
      barsSvg += `</g>`;
    });

    el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="overflow:visible;display:block">${gridSvg}${barsSvg}</svg>`;
    el.querySelectorAll(".chart-hover-group").forEach((g) => {
      g.addEventListener("mousemove", (e) => showTip(e, g.getAttribute("data-tip")));
      g.addEventListener("mouseleave", hideTip);
    });
  }

  function renderExpenseDonut(containerId, breakdown) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!breakdown || breakdown.length === 0) {
      renderEmpty(el, "No fuel or expense entries in this period.");
      return;
    }

    const total = breakdown.reduce((s, r) => s + Number(r.amount || 0), 0);
    const size = 166;
    const r = 62;
    const cx = size / 2;
    const cy = size / 2;
    const circ = 2 * Math.PI * r;
    let offset = 0;

    let slices = "";
    breakdown.slice(0, 8).forEach((item, idx) => {
      const pct = total > 0 ? item.amount / total : 0;
      const len = Math.max(0, pct * circ);
      const col = PALETTE[idx % PALETTE.length];
      const tipHtml = `<strong>${escapeAttr(item.category)}</strong><br/>${fmtINR(item.amount)} (${item.pct}%)`;
      slices += `<circle class="donut-seg" data-tip="${escapeAttr(tipHtml)}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${col}" stroke-width="22" stroke-dasharray="${len} ${circ}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})" style="cursor:pointer;transition:opacity 0.15s" />`;
      offset += len;
    });

    const listHtml = breakdown.slice(0, 6).map((item, idx) => `
      <div class="donut-row">
        <div class="donut-row-left">
          <span class="legend-swatch" style="background:${PALETTE[idx % PALETTE.length]};flex-shrink:0"></span>
          <span class="donut-row-name" title="${escapeAttr(item.category)}">${escapeAttr(item.category)}</span>
        </div>
        <div class="tabular" style="font-weight:600;white-space:nowrap">${fmtINR(item.amount)} <span style="color:#64748b;font-weight:400">(${item.pct}%)</span></div>
      </div>
    `).join("");

    el.innerHTML = `
      <div class="donut-wrap">
        <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="flex-shrink:0">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="22" />
          ${slices}
          <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="10.5" fill="#64748b" font-weight="600">TOTAL SPEND</text>
          <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="14" fill="#0f172a" font-weight="800">${fmtShort(total)}</text>
        </svg>
        <div class="donut-list">${listHtml}</div>
      </div>
    `;

    el.querySelectorAll(".donut-seg").forEach((seg) => {
      seg.addEventListener("mousemove", (e) => showTip(e, seg.getAttribute("data-tip")));
      seg.addEventListener("mouseleave", hideTip);
    });
  }

  function renderMileageChart(containerId, series) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!series || series.length < 2) {
      renderEmpty(el, "Log at least 2 full-tank fills to view mileage trend (km/L).");
      return;
    }

    const width = Math.max(el.clientWidth || 540, 320);
    const height = 225;
    const pad = { top: 20, right: 20, bottom: 34, left: 48 };
    const cw = width - pad.left - pad.right;
    const ch = height - pad.top - pad.bottom;

    const vals = series.map((d) => Number(d.mileage_kmpl || 0));
    const minV = Math.max(0, Math.floor(Math.min(...vals) - 1.2));
    const maxV = Math.ceil(Math.max(...vals) + 1.2);
    const span = maxV - minV || 1;
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;

    const xPos = (i) => pad.left + (i / (series.length - 1)) * cw;
    const yPos = (v) => pad.top + ((maxV - v) / span) * ch;

    let grid = "";
    for (let i = 0; i <= 4; i++) {
      const v = minV + (span / 4) * i;
      const y = yPos(v);
      grid += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3,3" />`;
      grid += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="#64748b">${v.toFixed(1)}</text>`;
    }

    const avgY = yPos(avg);
    grid += `<line x1="${pad.left}" y1="${avgY}" x2="${width - pad.right}" y2="${avgY}" stroke="#0d9488" stroke-dasharray="5,4" opacity="0.7" />`;
    grid += `<text x="${width - pad.right}" y="${avgY - 5}" text-anchor="end" font-size="10" fill="#0f766e" font-weight="700">Avg ${avg.toFixed(2)} km/L</text>`;

    const points = series.map((d, i) => `${xPos(i)},${yPos(d.mileage_kmpl)}`);
    const areaPath = `M ${xPos(0)},${height - pad.bottom} L ${points.join(" L ")} L ${xPos(series.length - 1)},${height - pad.bottom} Z`;
    const linePath = `M ${points.join(" L ")}`;

    let dots = "";
    series.forEach((d, i) => {
      const cx = xPos(i);
      const cy = yPos(d.mileage_kmpl);
      const labelDate = d.date.slice(5);
      const tipHtml = `
        <div style="font-weight:700;margin-bottom:3px">${escapeAttr(d.date)}</div>
        <div>Mileage: <strong style="color:#34d399">${d.mileage_kmpl} km/L</strong></div>
        <div>Fuel Cost/KM: <strong>₹${d.fuel_cost_per_km}</strong></div>
        <div>Cycle: ${d.cycle_km} km / ${d.cycle_liters} L</div>
        <div style="color:#94a3b8">${escapeAttr(d.station || "Odo " + Number(d.odometer).toLocaleString("en-IN") + " km")}</div>
      `;
      dots += `<circle class="line-dot" data-tip="${escapeAttr(tipHtml)}" cx="${cx}" cy="${cy}" r="5" fill="#fff" stroke="#0d9488" stroke-width="2.5" style="cursor:pointer" />`;
      if (series.length <= 10 || i === 0 || i === series.length - 1 || i % 2 === 0) {
        dots += `<text x="${cx}" y="${height - 10}" text-anchor="middle" font-size="10.5" fill="#64748b">${labelDate}</text>`;
      }
    });

    el.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="overflow:visible;display:block">
        <defs>
          <linearGradient id="mileageGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0d9488" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#0d9488" stop-opacity="0.0" />
          </linearGradient>
        </defs>
        ${grid}
        <path d="${areaPath}" fill="url(#mileageGrad)" />
        <path d="${linePath}" fill="none" stroke="#0d9488" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
        ${dots}
      </svg>
    `;

    el.querySelectorAll(".line-dot").forEach((dot) => {
      dot.addEventListener("mousemove", (e) => showTip(e, dot.getAttribute("data-tip")));
      dot.addEventListener("mouseleave", hideTip);
    });
  }

  global.Charts = { renderPnlBarChart, renderExpenseDonut, renderMileageChart, PALETTE };
})(window);
