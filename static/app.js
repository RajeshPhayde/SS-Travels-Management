/* TravellerLedger — Full-Stack SPA Client */
(function () {
  "use strict";

  const EXPENSE_CATEGORIES = [
    "Toll & FASTag",
    "Driver Bata & Salary",
    "Maintenance & Repair",
    "Oil & Filter",
    "Tyres & Alignment",
    "Insurance",
    "Permit & Road Tax",
    "Fitness & PUC",
    "Parking",
    "Cleaning & Wash",
    "EMI / Loan",
    "Other",
  ];

  const VIEW_META = {
    dashboard: { title: "Dashboard", sub: "Live overview of your travel fleet business" },
    bookings:  { title: "Bookings & Trips", sub: "Manage customer reservations, billing, advances & balance due" },
    fuelings:  { title: "Fueling & Mileage", sub: "Track diesel fills, pump rates & exact tank-to-tank km/L" },
    expenses:  { title: "Expenses", sub: "Tolls, driver bata, service, EMI, insurance & trip-linked costs" },
    loans:     { title: "Loans & EMIs", sub: "Track pending EMIs, fixed/floating rates & lump-sum part-payments to reduce EMI" },
    odometer:  { title: "KM Running", sub: "Unified odometer timeline, empty runs & service alerts" },
    reports:   { title: "Reports & P&L", sub: "Monthly profit/loss, unit economics & Excel CSV exports" },
    settings:  { title: "Fleet & Backup", sub: "Add vehicles, manage document expiry dates, security & SQLite backup" },
  };

  const state = {
    view: "dashboard",
    range: { preset: "last_90", start: "", end: "" },
    selectedVehicleId: localStorage.getItem("traveller_vehicle_filter") || "all",
    vehicles: [],
    vehicle: null,
    dashboard: null,
    bookings: [],
    fuelings: [],
    expenses: [],
    loans: [],
    kmData: null,
    user: null,
    activeSessions: 0,
  };

  /* ---------- Utilities ---------- */
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function fmtINR(v, decimals = 0) {
    const n = Number(v || 0);
    const abs = Math.abs(n).toLocaleString("en-IN", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    return (n < 0 ? "-₹" : "₹") + abs;
  }

  function fmtNum(v, decimals = 0) {
    return Number(v || 0).toLocaleString("en-IN", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function todayIso() {
    const d = new Date();
    const off = d.getTimezoneOffset();
    const local = new Date(d.getTime() - off * 60000);
    return local.toISOString().slice(0, 10);
  }

  function shiftDate(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const off = d.getTimezoneOffset();
    return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
  }

  function computePresetDates(preset) {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const fmt = (dt) => {
      const off = dt.getTimezoneOffset();
      return new Date(dt.getTime() - off * 60000).toISOString().slice(0, 10);
    };
    if (preset === "all") return { start: "", end: "" };
    if (preset === "this_month") return { start: fmt(new Date(y, m, 1)), end: fmt(new Date(y, m + 1, 0)) };
    if (preset === "last_month") return { start: fmt(new Date(y, m - 1, 1)), end: fmt(new Date(y, m, 0)) };
    if (preset === "last_90") return { start: shiftDate(-90), end: shiftDate(365) }; // include upcoming bookings in dashboard view
    if (preset === "this_year") return { start: `${y}-01-01`, end: `${y}-12-31` };
    return { start: $("#filterStart").value, end: $("#filterEnd").value };
  }

  function queryString(extra = {}) {
    const params = new URLSearchParams();
    if (state.range.start) params.set("start", state.range.start);
    if (state.range.end) params.set("end", state.range.end);
    if (state.selectedVehicleId && state.selectedVehicleId !== "all") {
      params.set("vehicle_id", state.selectedVehicleId);
    }
    Object.entries(extra).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") params.set(k, v);
    });
    const s = params.toString();
    return s ? `?${s}` : "";
  }

  function vehicleBadge(regNo, name) {
    if (state.selectedVehicleId !== "all" || state.vehicles.length <= 1) return "";
    const label = regNo || name || "";
    if (!label) return "";
    return `<span class="veh-pill">${esc(label)}</span>`;
  }

  function getVehicleById(id) {
    return state.vehicles.find((v) => String(v.id) === String(id)) || state.vehicle || null;
  }

  function defaultModalVehicleId() {
    if (state.selectedVehicleId !== "all") return state.selectedVehicleId;
    const active = state.vehicles.find((v) => (v.status || "Active") === "Active");
    return String((active || state.vehicles[0] || {}).id || 1);
  }

  function populateVehicleSelects() {
    const optionsHtml = state.vehicles.map((v) => {
      const lbl = v.reg_no ? `${v.reg_no} — ${v.name}` : v.name;
      const suffix = v.status && v.status !== "Active" ? ` (${v.status})` : "";
      return `<option value="${v.id}">${esc(lbl + suffix)}</option>`;
    }).join("");

    const globalSel = $("#globalVehicleFilter");
    if (globalSel) {
      globalSel.innerHTML = `<option value="all">All Vehicles (${state.vehicles.length})</option>` + optionsHtml;
      globalSel.value = state.selectedVehicleId;
      if (globalSel.value !== state.selectedVehicleId) {
        state.selectedVehicleId = "all";
        globalSel.value = "all";
        localStorage.setItem("traveller_vehicle_filter", "all");
      }
    }

    ["#bVehicleSelect", "#fVehicleSelect", "#eVehicleSelect", "#kVehicleSelect", "#lVehicleSelect"].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      const prev = el.value;
      el.innerHTML = optionsHtml;
      if (prev && el.querySelector(`option[value="${prev}"]`)) {
        el.value = prev;
      }
    });
  }

  function updateSidebarVehicleChip() {
    const isAll = state.selectedVehicleId === "all";
    if (!isAll) {
      const v = getVehicleById(state.selectedVehicleId);
      if (v) {
        $("#sidebarModel").textContent = v.model || v.name || "TravellerLedger";
        $("#sidebarReg").textContent = v.reg_no || v.name || "Vehicle";
        $("#sidebarSeats").textContent = `${v.seating_capacity || 17}-Seater ${v.fuel_type || "Diesel"}`;
        $("#sidebarOdo").textContent = `${fmtNum(v.current_odometer || 0)} km`;
        return;
      }
    }
    if (state.vehicles.length <= 1 && state.vehicles[0]) {
      const v = state.vehicles[0];
      $("#sidebarModel").textContent = v.model || v.name || "Force Traveller";
      $("#sidebarReg").textContent = v.reg_no || v.name || "Force Traveller";
      $("#sidebarSeats").textContent = `${v.seating_capacity || 17}-Seater ${v.fuel_type || "Diesel"}`;
      $("#sidebarOdo").textContent = `${fmtNum(v.current_odometer || 0)} km`;
    } else {
      const activeCount = state.vehicles.filter((v) => (v.status || "Active") === "Active").length;
      const totalRun = state.vehicles.reduce((s, v) => s + Number(v.total_run_since_opening || 0), 0);
      $("#sidebarModel").textContent = `${state.vehicles.length} Fleet Vehicles`;
      $("#sidebarReg").textContent = `All Vehicles (${state.vehicles.length})`;
      $("#sidebarSeats").textContent = `${activeCount} Active`;
      $("#sidebarOdo").textContent = `${fmtNum(totalRun)} km run`;
    }
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const contentType = res.headers.get("content-type") || "";
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      if (contentType.includes("application/json")) {
        const err = await res.json().catch(() => ({}));
        if (err.error) msg = err.error;
      }
      if (res.status === 401 && !url.startsWith("/api/auth/")) {
        state.user = null;
        showAuthGate("login", "Your session expired. Please sign in again.");
      }
      throw new Error(msg);
    }
    return contentType.includes("application/json") ? res.json() : res.text();
  }

  function showAuthError(msg) {
    const el = $("#authError");
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.classList.add("show");
    } else {
      el.textContent = "";
      el.classList.remove("show");
    }
  }

  function updateAccountUI() {
    const u = state.user;
    const bar = $("#accountBar");
    if (!u) {
      if (bar) bar.style.display = "none";
      return;
    }
    const name = u.display_name || u.username;
    if (bar) bar.style.display = "flex";
    $("#accountAvatar").textContent = name.charAt(0).toUpperCase();
    $("#accountName").textContent = name;
    $("#accountRole").textContent = `@${u.username}`;
    const su = $("#settingsAccountUser");
    if (su) su.textContent = `${name} (@${u.username})`;
    const sc = $("#settingsSessionCount");
    if (sc) {
      const count = state.activeSessions || 1;
      sc.textContent = `${count} active session${count === 1 ? "" : "s"}`;
    }
  }

  function showAuthGate(mode, message = "") {
    document.body.classList.add("auth-locked");
    $("#authGate").classList.remove("hidden");
    $("#authLoading").style.display = "none";
    $("#loginForm").style.display = mode === "login" ? "flex" : "none";
    $("#setupForm").style.display = mode === "setup" ? "flex" : "none";
    $("#authSubtitle").textContent = mode === "setup"
      ? "Create your admin login to secure this app"
      : "Sign in to access your travel business ledger";
    showAuthError(message);
    setTimeout(() => {
      const focusEl = mode === "setup" ? $("#setupDisplayName") : $("#loginUsername");
      if (focusEl) focusEl.focus();
    }, 30);
  }

  function hideAuthGate(user, activeSessions = 1) {
    state.user = user;
    state.activeSessions = activeSessions;
    document.body.classList.remove("auth-locked");
    $("#authGate").classList.add("hidden");
    showAuthError("");
    updateAccountUI();
  }

  async function checkAuthAndBoot() {
    try {
      const status = await api("/api/auth/status");
      if (status.needs_setup) {
        showAuthGate("setup");
        return;
      }
      if (!status.authenticated || !status.user) {
        showAuthGate("login");
        return;
      }
      hideAuthGate(status.user, status.active_sessions || 1);
      await refreshAll();
    } catch (err) {
      showAuthGate("login", err.message || "Unable to verify authentication status.");
    }
  }

  async function handleLogout() {
    try {
      await api("/api/auth/logout", { method: "POST", body: JSON.stringify({}) });
    } catch (_) {}
    state.user = null;
    state.activeSessions = 0;
    updateAccountUI();
    closeSidebar();
    $("#loginPassword").value = "";
    showAuthGate("login");
    toast("Signed out securely.", "info");
  }

  function toast(message, type = "success") {
    const c = $("#toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    c.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 3000);
  }

  function statusBadge(status) {
    const map = {
      Completed: "badge-success",
      Paid: "badge-success",
      Ongoing: "badge-indigo",
      Upcoming: "badge-info",
      Partial: "badge-warning",
      Pending: "badge-danger",
      Cancelled: "badge-neutral",
    };
    return `<span class="badge ${map[status] || "badge-neutral"}">${esc(status)}</span>`;
  }

  function downloadCsv(type) {
    window.location.href = `/api/export/${type}.csv${queryString()}`;
    toast(`Exporting ${type} CSV...`, "info");
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add("open");
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove("open");
  }

  function closeSidebar() {
    $("#sidebar").classList.remove("open");
    $("#sidebarOverlay").classList.remove("open");
  }

  /* ---------- Navigation ---------- */
  async function switchView(view) {
    if (!VIEW_META[view]) return;
    state.view = view;
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
    $("#pageTitle").textContent = VIEW_META[view].title;
    $("#pageSubtitle").textContent = VIEW_META[view].sub;
    closeSidebar();
    await refreshCurrentView();
  }

  async function refreshAll() {
    try {
      const h = await api("/api/health");
      const dbText = $("#dbStatusText");
      if (dbText && h && h.db_engine) {
        dbText.textContent = h.db_engine === "mongodb" ? "MongoDB Connected" : "Local Store Connected";
      }
    } catch (_) {}
    await refreshVehicle();
    await refreshCurrentView();
  }

  async function refreshVehicle() {
    try {
      const list = await api("/api/vehicles");
      state.vehicles = Array.isArray(list) ? list : [];
      if (state.selectedVehicleId !== "all" && !state.vehicles.some((v) => String(v.id) === String(state.selectedVehicleId))) {
        state.selectedVehicleId = "all";
        localStorage.setItem("traveller_vehicle_filter", "all");
      }
      state.vehicle = state.selectedVehicleId !== "all"
        ? getVehicleById(state.selectedVehicleId)
        : (state.vehicles[0] || null);
      populateVehicleSelects();
      updateSidebarVehicleChip();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function refreshCurrentView() {
    try {
      if (state.view === "dashboard" || state.view === "reports") {
        const dash = await api(`/api/dashboard${queryString()}`);
        state.dashboard = dash;
        renderDashboard(dash);
        renderReports(dash);
      }
      if (state.view === "bookings") {
        await loadBookings();
      } else if (state.view === "fuelings") {
        await loadFuelings();
      } else if (state.view === "expenses") {
        await loadExpenses();
      } else if (state.view === "loans") {
        await loadLoans();
      } else if (state.view === "odometer") {
        await loadKmTimeline();
      } else if (state.view === "settings") {
        await loadSettings();
      }
    } catch (err) {
      toast(err.message, "error");
    }
  }

  /* ---------- Dashboard ---------- */
  function renderDashboard(d) {
    const k = d.kpis;
    const km = d.km_summary;

    // Sample banner
    const banner = $("#sampleBanner");
    if (d.is_sample_data) {
      banner.innerHTML = `
        <div class="sample-banner">
          <div><strong>Demo Data Loaded:</strong> Viewing sample Force Traveller N New records so you can explore charts &amp; mileage calculations right away.</div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-secondary btn-sm" id="bannerSettingsBtn">Edit Vehicle</button>
            <button class="btn btn-primary btn-sm" id="bannerClearBtn">Clear &amp; Start Fresh</button>
          </div>
        </div>
      `;
      $("#bannerSettingsBtn").onclick = () => switchView("settings");
      $("#bannerClearBtn").onclick = handleClearData;
    } else {
      banner.innerHTML = "";
    }

    // Alerts
    const alertsEl = $("#alertsStrip");
    if (d.alerts && d.alerts.length > 0) {
      alertsEl.innerHTML = `<div class="alerts-strip">` + d.alerts.map((a) => `
        <div class="alert-item ${a.severity}" data-goto="${esc(a.target)}">
          <div>
            <div class="alert-title">${esc(a.title)}</div>
            <div class="alert-msg">${esc(a.message)}</div>
          </div>
          <span style="font-size:15px;font-weight:700">→</span>
        </div>
      `).join("") + `</div>`;
      alertsEl.querySelectorAll("[data-goto]").forEach((el) => {
        el.onclick = () => switchView(el.dataset.goto);
      });
    } else {
      alertsEl.innerHTML = "";
    }

    // KPI Grid
    const kpis = [
      {
        label: "Billed Revenue", value: fmtINR(k.revenue_billed), accent: "#0d9488", soft: "#ccfbf1",
        foot: `${k.trip_count} trips (${k.completed_trips} completed) · ${fmtINR(k.rev_per_km, 1)}/km`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`,
      },
      {
        label: "Pending Collections", value: fmtINR(k.total_pending_all), accent: "#d97706", soft: "#fef3c7",
        foot: `Collected in period: ${fmtINR(k.revenue_collected)}`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
      },
      {
        label: "Total Expenses", value: fmtINR(k.total_expense), accent: "#ef4444", soft: "#fee2e2",
        foot: `Fuel ${fmtINR(k.fuel_cost)} · Other ${fmtINR(k.other_expense)}`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 2v20l3-2 3 2 3-2 3 2 4-2V2l-4 2-3-2-3 2-3-2Z"/></svg>`,
      },
      {
        label: "Net Profit", value: fmtINR(k.net_profit), accent: k.net_profit >= 0 ? "#059669" : "#dc2626", soft: k.net_profit >= 0 ? "#d1fae5" : "#fee2e2",
        valClass: k.net_profit >= 0 ? "positive" : "negative",
        foot: `Margin: ${k.profit_margin}% · ${fmtINR(k.profit_per_km, 1)}/km`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>`,
      },
      {
        label: "Total KM Run", value: `${fmtNum(k.total_km_run)} km`, accent: "#4f46e5", soft: "#e0e7ff",
        foot: km.is_fleet
          ? `Paid trips: ${fmtNum(k.trip_km)} km · ${km.active_vehicle_count} active vehicle(s)`
          : `Paid trips: ${fmtNum(k.trip_km)} km · Odo: ${fmtNum(km.current_odometer)} km`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>`,
      },
      {
        label: "Diesel Mileage", value: k.avg_mileage > 0 ? `${k.avg_mileage} km/L` : "—", accent: "#0284c7", soft: "#e0f2fe",
        foot: `${fmtNum(k.fuel_liters, 1)} L filled @ avg ${fmtINR(k.avg_diesel_rate, 2)}/L`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 22V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M15 11h2a2 2 0 0 1 2 2v4a2 2 0 0 0 4 0V9l-3-3"/></svg>`,
      },
      {
        label: "Fuel Cost / KM", value: k.fuel_per_km > 0 ? `${fmtINR(k.fuel_per_km, 2)}` : "—", accent: "#ea580c", soft: "#ffedd5",
        foot: `Diesel expense per kilometer driven`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M9 10h6M9 14h4"/></svg>`,
      },
      {
        label: "Total Cost / KM", value: k.cost_per_km > 0 ? `${fmtINR(k.cost_per_km, 2)}` : "—", accent: "#64748b", soft: "#f1f5f9",
        foot: `Fuel + tolls + bata + maintenance + EMI`,
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>`,
      },
    ];

    $("#kpiGrid").innerHTML = kpis.map((x) => `
      <div class="kpi-card" style="--kpi-accent:${x.accent};--kpi-soft:${x.soft}">
        <div class="kpi-head">
          <div class="kpi-label">${x.label}</div>
          <div class="kpi-icon">${x.icon}</div>
        </div>
        <div class="kpi-value ${x.valClass || ""}">${x.value}</div>
        <div class="kpi-foot">${x.foot}</div>
      </div>
    `).join("");

    // Fleet overview comparison (shown when 2+ vehicles and viewing All Vehicles)
    const fleetBox = $("#fleetOverviewCard");
    if (fleetBox) {
      if (state.selectedVehicleId === "all" && d.vehicle_breakdown && d.vehicle_breakdown.length > 1) {
        fleetBox.innerHTML = `
          <div class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Fleet Performance Comparison</h2>
                <div class="card-sub">Revenue, operating expenses, profit &amp; mileage per vehicle</div>
              </div>
              <button class="btn btn-secondary btn-sm" data-goto="settings">Manage Fleet</button>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th>Status</th>
                    <th class="num">Odometer</th>
                    <th class="num">Trips / KM</th>
                    <th class="num">Revenue (₹)</th>
                    <th class="num">Expenses (₹)</th>
                    <th class="num">Net Profit (₹)</th>
                    <th class="num">Mileage</th>
                    <th class="num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${d.vehicle_breakdown.map((v) => `
                    <tr>
                      <td>
                        <div class="cell-main">${esc(v.name)}</div>
                        <div class="cell-sub">${esc(v.reg_no || v.model || "—")}</div>
                      </td>
                      <td>${statusBadge(v.status === "Active" ? "Completed" : (v.status === "Maintenance" ? "Partial" : "Cancelled")).replace(/>([^<]+)</, `>${esc(v.status)}<`)}</td>
                      <td class="num">${fmtNum(v.current_odometer)} km</td>
                      <td class="num">${v.trips} · ${fmtNum(v.trip_km)} km</td>
                      <td class="num">${fmtINR(v.revenue)}</td>
                      <td class="num">${fmtINR(v.total_expense)}</td>
                      <td class="num" style="font-weight:700;color:${v.net_profit >= 0 ? "var(--success)" : "var(--danger)"}">${fmtINR(v.net_profit)}</td>
                      <td class="num">${v.avg_mileage > 0 ? `${v.avg_mileage} km/L` : "—"}</td>
                      <td class="num"><button class="btn btn-secondary btn-sm" onclick="window._selectVehicle(${v.id})">View</button></td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
          </div>
        `;
      } else {
        fleetBox.innerHTML = "";
      }
    }

    // Charts
    Charts.renderPnlBarChart("pnlChart", d.monthly_series);
    Charts.renderExpenseDonut("expenseDonut", d.expense_breakdown);
    Charts.renderMileageChart("mileageChart", d.mileage_series);

    // Service health box
    if (km.is_fleet && km.vehicle_services && km.vehicle_services.length > 1) {
      $("#serviceHealthBox").innerHTML = `
        <div style="display:flex;flex-direction:column;gap:12px">
          ${km.vehicle_services.map((vs) => {
            const drv = Math.max(0, vs.current_odometer - vs.last_service_km);
            const p = Math.min(100, Math.round((drv / vs.service_interval_km) * 100));
            const cls = vs.km_to_service <= 0 ? "danger" : (vs.km_to_service <= 1500 ? "warn" : "");
            return `
              <div>
                <div style="display:flex;justify-content:space-between;font-size:12.5px;align-items:baseline">
                  <strong>${esc(vs.reg_no || vs.name)}</strong>
                  <span class="tabular" style="font-weight:700">${fmtNum(vs.current_odometer)} km</span>
                </div>
                <div class="progress-track" style="height:8px;margin-top:5px"><div class="progress-fill ${cls}" style="width:${p}%"></div></div>
                <div style="font-size:11.5px;margin-top:3px;color:${vs.km_to_service <= 0 ? "var(--danger)" : "var(--text-muted)"}">
                  ${vs.km_to_service <= 0 ? `Overdue by ${fmtNum(Math.abs(vs.km_to_service))} km` : `${fmtNum(vs.km_to_service)} km to next service`}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
    } else {
      const driven = Math.max(0, km.current_odometer - km.last_service_km);
      const pct = Math.min(100, Math.round((driven / km.service_interval_km) * 100));
      const fillCls = km.km_to_service <= 0 ? "danger" : (km.km_to_service <= 1500 ? "warn" : "");
      $("#serviceHealthBox").innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px">
          <span style="font-size:12px;color:var(--text-muted);font-weight:600">CURRENT ODOMETER</span>
          <span class="tabular" style="font-size:22px;font-weight:800">${fmtNum(km.current_odometer)} km</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-top:12px">
          <span>Next Service Target</span>
          <strong class="tabular">${fmtNum(km.next_service_km)} km</strong>
        </div>
        <div class="progress-track"><div class="progress-fill ${fillCls}" style="width:${pct}%"></div></div>
        <div style="font-size:12px;margin-top:6px;color:${km.km_to_service <= 0 ? "var(--danger)" : "var(--text-muted)"}">
          ${km.km_to_service <= 0
            ? `Overdue by ${fmtNum(Math.abs(km.km_to_service))} km — schedule service soon!`
            : `${fmtNum(km.km_to_service)} km remaining (${pct}% of ${fmtNum(km.service_interval_km)} km interval)`}
        </div>
        <hr style="border:0;border-top:1px solid var(--border);margin:14px 0" />
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;font-size:12.5px">
          <div><div style="color:var(--text-muted)">Paid Trip KM</div><strong class="tabular">${fmtNum(km.trip_km)} km</strong></div>
          <div><div style="color:var(--text-muted)">Empty / Other KM</div><strong class="tabular">${fmtNum(km.other_logged_km)} km (${km.dead_km_pct}%)</strong></div>
        </div>
      `;
    }

    // Upcoming Trips
    const upEl = $("#upcomingTripsList");
    if (!d.upcoming_trips || d.upcoming_trips.length === 0) {
      upEl.innerHTML = `<div class="empty-state" style="padding:26px">No upcoming or ongoing trips scheduled.</div>`;
    } else {
      upEl.innerHTML = d.upcoming_trips.map((b) => `
        <div class="list-row">
          <div class="list-row-left">
            <div class="list-dot booking">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            </div>
            <div style="min-width:0">
              <div class="list-title">${esc(b.customer_name)} — ${esc(b.drop_location || b.pickup_location || "Trip")}</div>
              <div class="list-meta">${vehicleBadge(b.vehicle_reg_no, b.vehicle_name)} ${esc(b.trip_start_date)}${b.trip_end_date && b.trip_end_date !== b.trip_start_date ? " to " + esc(b.trip_end_date) : ""} · ${statusBadge(b.status)}</div>
            </div>
          </div>
          <div style="text-align:right">
            <div class="list-amt in">${fmtINR(b.total_amount)}</div>
            <div class="list-meta">${b.balance_amount > 0 ? "Bal " + fmtINR(b.balance_amount) : "Paid"}</div>
          </div>
        </div>
      `).join("");
    }

    // Recent Activity
    const actEl = $("#recentActivityList");
    if (!d.recent_activity || d.recent_activity.length === 0) {
      actEl.innerHTML = `<div class="empty-state" style="padding:26px">No entries yet. Use + Booking, + Fuel, or + Expense above.</div>`;
    } else {
      actEl.innerHTML = d.recent_activity.map((a) => `
        <div class="list-row">
          <div class="list-row-left">
            <div class="list-dot ${a.kind}">${a.kind === "booking" ? "₹" : (a.kind === "fueling" ? "⛽" : "🧾")}</div>
            <div style="min-width:0">
              <div class="list-title">${esc(a.title)}</div>
              <div class="list-meta">${esc(a.date)} · ${esc(a.subtitle)}</div>
            </div>
          </div>
          <div class="list-amt ${a.direction}">${a.direction === "in" ? "+" : "-"}${fmtINR(a.amount)}</div>
        </div>
      `).join("");
    }
  }

  /* ---------- Bookings ---------- */
  async function loadBookings() {
    const status = $("#bookingStatusFilter").value;
    const pay = $("#bookingPayFilter").value;
    const q = $("#bookingSearch").value.trim();
    const rows = await api(`/api/bookings${queryString({ status, payment_status: pay, q })}`);
    state.bookings = rows;

    const active = rows.filter((r) => r.status !== "Cancelled");
    const totalBilled = active.reduce((s, r) => s + Number(r.total_amount || 0), 0);
    const totalPaid = active.reduce((s, r) => s + Number(r.advance_paid || 0), 0);
    const totalBal = active.reduce((s, r) => s + Number(r.balance_amount || 0), 0);
    const totalKm = active.reduce((s, r) => s + Number(r.total_km || 0), 0);

    $("#bookingsSummary").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-label">Trips Shown</div><div class="mini-stat-value">${rows.length}</div><div class="mini-stat-sub">${active.length} active</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Total Billed</div><div class="mini-stat-value">${fmtINR(totalBilled)}</div><div class="mini-stat-sub">${fmtNum(totalKm)} total km</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Collected</div><div class="mini-stat-value" style="color:var(--success)">${fmtINR(totalPaid)}</div><div class="mini-stat-sub">Advance &amp; settled</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Balance Due</div><div class="mini-stat-value" style="color:${totalBal > 0 ? "var(--danger)" : "var(--text)"}">${fmtINR(totalBal)}</div><div class="mini-stat-sub">Pending collection</div></div>
    `;

    const tbody = $("#bookingsTableBody");
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state">No bookings found. Click <strong>+ New Booking</strong> to add your first trip.</div></td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((b) => {
      const route = [b.pickup_location, b.drop_location].filter(Boolean).join(" → ") || b.trip_type;
      const tripNet = Number(b.total_amount || 0) - Number(b.linked_expenses || 0);
      return `
        <tr>
          <td>
            <div class="cell-main">${esc(b.booking_code)} ${vehicleBadge(b.vehicle_reg_no, b.vehicle_name)}</div>
            <div class="cell-sub">${esc(b.trip_start_date)}${b.trip_end_date && b.trip_end_date !== b.trip_start_date ? " → " + esc(b.trip_end_date) : ""}</div>
          </td>
          <td>
            <div class="cell-main">${esc(b.customer_name)} ${b.customer_phone ? `<span style="color:var(--text-muted);font-weight:400">· ${esc(b.customer_phone)}</span>` : ""}</div>
            <div class="cell-sub">${esc(route)} · ${b.passengers} pax</div>
          </td>
          <td>
            <div class="cell-main">${esc(b.driver_name || "—")}</div>
            <div class="cell-sub tabular">${b.total_km > 0 ? `${fmtNum(b.total_km)} km` : esc(b.rate_type)}${b.linked_expenses > 0 ? ` · Exp ${fmtINR(b.linked_expenses)}` : ""}</div>
          </td>
          <td class="num">
            <div class="cell-main">${fmtINR(b.total_amount)}</div>
            ${b.linked_expenses > 0 ? `<div class="cell-sub" style="color:var(--success)">Net ${fmtINR(tripNet)}</div>` : `<div class="cell-sub">${esc(b.rate_type)}</div>`}
          </td>
          <td class="num">
            <div style="color:var(--success);font-weight:600">${fmtINR(b.advance_paid)}</div>
            <div class="cell-sub" style="color:${b.balance_amount > 0 ? "var(--danger)" : "var(--text-muted)"}">${b.balance_amount > 0 ? "Bal " + fmtINR(b.balance_amount) : "Settled"}</div>
          </td>
          <td>
            <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start">
              ${statusBadge(b.status)}
              ${b.status !== "Cancelled" ? statusBadge(b.payment_status) : ""}
            </div>
          </td>
          <td class="num">
            <div class="row-actions">
              ${b.balance_amount > 0.01 && b.status !== "Cancelled" ? `<button class="btn-icon success" title="Mark Paid" onclick="window._markPaid(${b.id})">✓</button>` : ""}
              <button class="btn-icon" title="Invoice / Duty Slip" onclick="window._printBooking(${b.id})">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
              </button>
              <button class="btn-icon" title="Edit" onclick="window._editBooking(${b.id})">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button class="btn-icon danger" title="Delete" onclick="window._deleteRecord('bookings', ${b.id})">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join("");
  }

  /* ---------- Fuelings ---------- */
  async function loadFuelings() {
    const rows = await api(`/api/fuelings${queryString()}`);
    state.fuelings = rows;

    const totalCost = rows.reduce((s, r) => s + Number(r.total_cost || 0), 0);
    const totalLiters = rows.reduce((s, r) => s + Number(r.liters || 0), 0);
    const avgRate = totalLiters > 0 ? totalCost / totalLiters : 0;
    const cycles = rows.filter((r) => r.cycle_km && r.cycle_liters);
    const cycKm = cycles.reduce((s, r) => s + Number(r.cycle_km), 0);
    const cycL = cycles.reduce((s, r) => s + Number(r.cycle_liters), 0);
    const avgMileage = cycL > 0 ? cycKm / cycL : 0;
    const fuelPerKm = cycKm > 0 ? (cycles.reduce((s, r) => s + (r.fuel_cost_per_km * r.cycle_km), 0) / cycKm) : 0;

    $("#fuelSummary").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-label">Diesel Spent</div><div class="mini-stat-value">${fmtINR(totalCost)}</div><div class="mini-stat-sub">${rows.length} refill(s)</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Total Liters</div><div class="mini-stat-value">${fmtNum(totalLiters, 1)} L</div><div class="mini-stat-sub">Avg rate ${fmtINR(avgRate, 2)}/L</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Avg Mileage</div><div class="mini-stat-value" style="color:var(--primary)">${avgMileage > 0 ? avgMileage.toFixed(2) + " km/L" : "—"}</div><div class="mini-stat-sub">Tank-to-tank (${cycles.length} cycles)</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Fuel Cost / KM</div><div class="mini-stat-value">${fuelPerKm > 0 ? fmtINR(fuelPerKm, 2) : "—"}</div><div class="mini-stat-sub">Per km diesel cost</div></div>
    `;

    const tbody = $("#fuelTableBody");
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state">No diesel fill entries yet. Click <strong>+ Add Fueling</strong> to start tracking mileage.</div></td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((f) => {
      const mBadge = f.mileage_kmpl
        ? `<span class="badge ${f.mileage_kmpl >= 9.2 ? "badge-success" : "badge-warning"}">${f.mileage_kmpl} km/L</span><div class="cell-sub">${fmtINR(f.fuel_cost_per_km, 2)}/km</div>`
        : `<span class="cell-sub">${f.full_tank ? "Baseline" : "Partial"}</span>`;
      return `
        <tr>
          <td><div class="cell-main">${esc(f.date)} ${vehicleBadge(f.vehicle_reg_no, f.vehicle_name)}</div><div class="cell-sub">${esc(f.payment_mode)}</div></td>
          <td class="num"><strong>${fmtNum(f.odometer, 1)} km</strong></td>
          <td class="num">${f.distance_since_prev ? fmtNum(f.distance_since_prev, 1) + " km" : "—"}</td>
          <td class="num">${fmtNum(f.liters, 2)} L</td>
          <td class="num">${fmtINR(f.rate_per_liter, 2)}</td>
          <td class="num"><strong>${fmtINR(f.total_cost)}</strong></td>
          <td class="num">${mBadge}</td>
          <td>
            <div>${f.full_tank ? `<span class="badge badge-teal">Full Tank</span>` : `<span class="badge badge-neutral">Partial</span>`}</div>
            <div class="cell-sub">${esc(f.station || f.filled_by || "—")}</div>
          </td>
          <td class="num">
            <div class="row-actions">
              <button class="btn-icon" title="Edit" onclick="window._editFuel(${f.id})">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button class="btn-icon danger" title="Delete" onclick="window._deleteRecord('fuelings', ${f.id})">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join("");
  }

  /* ---------- Expenses ---------- */
  async function loadExpenses() {
    const category = $("#expenseCategoryFilter").value;
    const q = $("#expenseSearch").value.trim();
    const rows = await api(`/api/expenses${queryString({ category, q })}`);
    state.expenses = rows;

    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const byCat = {};
    rows.forEach((r) => { byCat[r.category] = (byCat[r.category] || 0) + Number(r.amount || 0); });
    const top = Object.entries(byCat).sort((a, b) => b[1] - a[1])[0];
    const linkedCount = rows.filter((r) => r.booking_id).length;

    $("#expenseSummary").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-label">Total Expenses</div><div class="mini-stat-value" style="color:var(--danger)">${fmtINR(total)}</div><div class="mini-stat-sub">Excluding diesel</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Entries</div><div class="mini-stat-value">${rows.length}</div><div class="mini-stat-sub">${linkedCount} linked to bookings</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Top Category</div><div class="mini-stat-value" style="font-size:15px">${top ? esc(top[0]) : "—"}</div><div class="mini-stat-sub">${top ? fmtINR(top[1]) : "No data"}</div></div>
    `;

    const tbody = $("#expenseTableBody");
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8"><div class="empty-state">No expenses match your filter. Click <strong>+ Add Expense</strong> to log tolls, bata, repair or EMI.</div></td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((e) => `
      <tr>
        <td><div>${esc(e.date)}</div>${vehicleBadge(e.vehicle_reg_no, e.vehicle_name)}</td>
        <td><span class="badge badge-neutral">${esc(e.category)}</span></td>
        <td><div class="cell-main">${esc(e.vendor || "—")}</div><div class="cell-sub">${esc(e.notes || "")}</div></td>
        <td>${e.booking_code ? `<span class="badge badge-indigo">${esc(e.booking_code)}</span><div class="cell-sub">${esc(e.booking_customer || "")}</div>` : `<span class="cell-sub">General</span>`}</td>
        <td>${esc(e.payment_mode)}</td>
        <td class="num">${e.odometer ? fmtNum(e.odometer) + " km" : "—"}</td>
        <td class="num"><strong>${fmtINR(e.amount)}</strong></td>
        <td class="num">
          <div class="row-actions">
            <button class="btn-icon" title="Edit" onclick="window._editExpense(${e.id})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
            <button class="btn-icon danger" title="Delete" onclick="window._deleteRecord('expenses', ${e.id})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
            </button>
          </div>
        </td>
      </tr>
    `).join("");
  }

  /* ---------- KM Running ---------- */
  async function loadKmTimeline() {
    const data = await api(`/api/km-timeline${queryString()}`);
    state.kmData = data;
    const s = data.summary;

    if (s.is_fleet && s.vehicle_services && s.vehicle_services.length > 1) {
      $("#kmSummaryStrip").innerHTML = `
        <div class="mini-stat"><div class="mini-stat-label">Fleet Vehicles</div><div class="mini-stat-value">${s.vehicle_count}</div><div class="mini-stat-sub">${s.active_vehicle_count} active</div></div>
        <div class="mini-stat"><div class="mini-stat-label">Total Fleet Run</div><div class="mini-stat-value" style="color:var(--indigo)">${fmtNum(s.total_run_since_opening)} km</div><div class="mini-stat-sub">Combined tracked run</div></div>
        <div class="mini-stat"><div class="mini-stat-label">Paid Trip KM</div><div class="mini-stat-value" style="color:var(--success)">${fmtNum(s.trip_km)} km</div><div class="mini-stat-sub">From bookings</div></div>
        <div class="mini-stat"><div class="mini-stat-label">Empty / Other KM</div><div class="mini-stat-value" style="color:var(--warning)">${fmtNum(s.other_logged_km)} km</div><div class="mini-stat-sub">${s.dead_km_pct}% of logged run</div></div>
      `;
      $("#serviceProgressCard").innerHTML = `
        <div class="service-fleet-grid">
          ${s.vehicle_services.map((vs) => {
            const drv = Math.max(0, vs.current_odometer - vs.last_service_km);
            const p = Math.min(100, Math.round((drv / vs.service_interval_km) * 100));
            const cls = vs.km_to_service <= 0 ? "danger" : (vs.km_to_service <= 1500 ? "warn" : "");
            return `
              <div class="service-fleet-item">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px">
                  <strong>${esc(vs.name)}</strong>
                  <span class="veh-pill">${esc(vs.reg_no || "—")}</span>
                </div>
                <div style="font-size:12px;color:var(--text-muted);margin-top:4px">
                  Odo: <strong class="tabular">${fmtNum(vs.current_odometer)} km</strong> · Next: <strong class="tabular">${fmtNum(vs.next_service_km)} km</strong>
                </div>
                <div class="progress-track"><div class="progress-fill ${cls}" style="width:${p}%"></div></div>
                <div style="font-size:11.5px;margin-top:5px;font-weight:600;color:${vs.km_to_service <= 0 ? "var(--danger)" : "var(--primary)"}">
                  ${vs.km_to_service <= 0 ? `Overdue by ${fmtNum(Math.abs(vs.km_to_service))} km` : `${fmtNum(vs.km_to_service)} km left`}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
    } else {
      $("#kmSummaryStrip").innerHTML = `
        <div class="mini-stat"><div class="mini-stat-label">Current Odometer</div><div class="mini-stat-value">${fmtNum(s.current_odometer)} km</div><div class="mini-stat-sub">Opening: ${fmtNum(s.opening_odometer)} km</div></div>
        <div class="mini-stat"><div class="mini-stat-label">Total Since Start</div><div class="mini-stat-value" style="color:var(--indigo)">${fmtNum(s.total_run_since_opening)} km</div><div class="mini-stat-sub">Lifetime tracked run</div></div>
        <div class="mini-stat"><div class="mini-stat-label">Paid Trip KM</div><div class="mini-stat-value" style="color:var(--success)">${fmtNum(s.trip_km)} km</div><div class="mini-stat-sub">From bookings</div></div>
        <div class="mini-stat"><div class="mini-stat-label">Empty / Other KM</div><div class="mini-stat-value" style="color:var(--warning)">${fmtNum(s.other_logged_km)} km</div><div class="mini-stat-sub">${s.dead_km_pct}% of logged run</div></div>
      `;

      const driven = Math.max(0, s.current_odometer - s.last_service_km);
      const pct = Math.min(100, Math.round((driven / s.service_interval_km) * 100));
      const cls = s.km_to_service <= 0 ? "danger" : (s.km_to_service <= 1500 ? "warn" : "");
      $("#serviceProgressCard").innerHTML = `
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px;font-size:13px">
          <span>Last Service: <strong>${fmtNum(s.last_service_km)} km</strong></span>
          <span>Interval: <strong>${fmtNum(s.service_interval_km)} km</strong></span>
          <span>Next Due At: <strong>${fmtNum(s.next_service_km)} km</strong></span>
          <span style="font-weight:700;color:${s.km_to_service <= 0 ? "var(--danger)" : "var(--primary)"}">
            ${s.km_to_service <= 0 ? `Overdue by ${fmtNum(Math.abs(s.km_to_service))} km` : `${fmtNum(s.km_to_service)} km left`}
          </span>
        </div>
        <div class="progress-track"><div class="progress-fill ${cls}" style="width:${pct}%"></div></div>
      `;
    }

    const srcFilter = $("#kmSourceFilter").value;
    const events = data.events.filter((e) => srcFilter === "All" || e.source === srcFilter);
    const tbody = $("#kmTableBody");
    if (events.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state">No kilometer readings found in this period.</div></td></tr>`;
      return;
    }

    tbody.innerHTML = events.map((e) => {
      const badge = e.source === "Booking"
        ? `<span class="badge badge-indigo">Booking</span>`
        : (e.source === "Fueling" ? `<span class="badge badge-warning">Fueling</span>` : `<span class="badge badge-neutral">KM Log</span>`);
      const actions = e.source === "KM Log"
        ? `<div class="row-actions">
             <button class="btn-icon" title="Edit" onclick="window._editKm(${e.source_id})"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>
             <button class="btn-icon danger" title="Delete" onclick="window._deleteRecord('odometer-logs', ${e.source_id})"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>
           </div>`
        : `<span class="cell-sub">Synced</span>`;
      return `
        <tr>
          <td><div>${esc(e.date)}</div>${vehicleBadge(e.vehicle_reg_no, e.vehicle_name)}</td>
          <td>${badge}</td>
          <td><div class="cell-main">${esc(e.label)}</div>${e.notes ? `<div class="cell-sub">${esc(e.notes)}</div>` : ""}</td>
          <td>${esc(e.purpose)}</td>
          <td class="num">${e.start_km !== null ? fmtNum(e.start_km, 1) : "—"}</td>
          <td class="num"><strong>${e.end_km !== null ? fmtNum(e.end_km, 1) : "—"}</strong></td>
          <td class="num">${e.distance_km > 0 ? `+${fmtNum(e.distance_km, 1)} km` : "—"}</td>
          <td>${esc(e.driver_name || "—")}</td>
          <td class="num">${actions}</td>
        </tr>
      `;
    }).join("");
  }

  /* ---------- Reports ---------- */
  function renderReports(d) {
    const k = d.kpis;
    $("#reportUnitStrip").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-label">Revenue / KM</div><div class="mini-stat-value" style="color:var(--primary)">${fmtINR(k.rev_per_km, 2)}</div><div class="mini-stat-sub">Per billed trip km</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Fuel / KM</div><div class="mini-stat-value" style="color:var(--warning)">${fmtINR(k.fuel_per_km, 2)}</div><div class="mini-stat-sub">Diesel cost</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Total Cost / KM</div><div class="mini-stat-value" style="color:var(--danger)">${fmtINR(k.cost_per_km, 2)}</div><div class="mini-stat-sub">All operating costs</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Profit / KM</div><div class="mini-stat-value" style="color:${k.profit_per_km >= 0 ? "var(--success)" : "var(--danger)"}">${fmtINR(k.profit_per_km, 2)}</div><div class="mini-stat-sub">${k.profit_margin}% margin</div></div>
    `;

    const tbody = $("#pnlTableBody");
    if (!d.monthly_series || d.monthly_series.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8"><div class="empty-state">No monthly data in this range.</div></td></tr>`;
    } else {
      let totRev = 0, totFuel = 0, totOther = 0, totExp = 0, totProfit = 0, totKm = 0;
      const rowsHtml = d.monthly_series.map((m) => {
        totRev += m.revenue; totFuel += m.fuel; totOther += m.other_expense;
        totExp += m.total_expense; totProfit += m.profit; totKm += m.km;
        const margin = m.revenue > 0 ? ((m.profit / m.revenue) * 100).toFixed(1) + "%" : "—";
        return `
          <tr>
            <td><strong>${esc(m.label)}</strong></td>
            <td class="num">${fmtNum(m.km)}</td>
            <td class="num">${fmtINR(m.revenue)}</td>
            <td class="num">${fmtINR(m.fuel)}</td>
            <td class="num">${fmtINR(m.other_expense)}</td>
            <td class="num">${fmtINR(m.total_expense)}</td>
            <td class="num" style="font-weight:700;color:${m.profit >= 0 ? "var(--success)" : "var(--danger)"}">${fmtINR(m.profit)}</td>
            <td class="num">${margin}</td>
          </tr>
        `;
      }).join("");
      const totMargin = totRev > 0 ? ((totProfit / totRev) * 100).toFixed(1) + "%" : "—";
      tbody.innerHTML = rowsHtml + `
        <tr style="background:#f1f5f9;font-weight:700">
          <td>TOTAL</td>
          <td class="num">${fmtNum(totKm)}</td>
          <td class="num">${fmtINR(totRev)}</td>
          <td class="num">${fmtINR(totFuel)}</td>
          <td class="num">${fmtINR(totOther)}</td>
          <td class="num">${fmtINR(totExp)}</td>
          <td class="num" style="color:${totProfit >= 0 ? "var(--success)" : "var(--danger)"}">${fmtINR(totProfit)}</td>
          <td class="num">${totMargin}</td>
        </tr>
      `;
    }

    const barsEl = $("#categoryBarsBox");
    if (!d.expense_breakdown || d.expense_breakdown.length === 0) {
      barsEl.innerHTML = `<div class="empty-state">No expenses recorded in this period.</div>`;
    } else {
      barsEl.innerHTML = d.expense_breakdown.map((c, idx) => `
        <div class="bar-row">
          <div class="bar-label-row">
            <strong>${esc(c.category)}</strong>
            <span class="tabular">${fmtINR(c.amount)} (${c.pct}%)</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${Math.max(2, c.pct)}%;background:${Charts.PALETTE[idx % Charts.PALETTE.length]}"></div>
          </div>
        </div>
      `).join("");
    }
  }

  /* ---------- Settings / Fleet ---------- */
  function vehicleStatusBadge(status) {
    if (status === "Maintenance") return `<span class="badge badge-warning">Maintenance</span>`;
    if (status === "Inactive") return `<span class="badge badge-neutral">Inactive</span>`;
    return `<span class="badge badge-success">Active</span>`;
  }

  function renderFleetList() {
    const el = $("#fleetList");
    if (!el) return;
    if (!state.vehicles.length) {
      el.innerHTML = `<div class="empty-state">No vehicles yet. Click <strong>+ Add Vehicle</strong> to register your first vehicle.</div>`;
      return;
    }
    el.innerHTML = state.vehicles.map((v) => {
      const isFiltered = String(state.selectedVehicleId) === String(v.id);
      const srvColor = v.km_to_service <= 0 ? "var(--danger)" : (v.km_to_service <= 1000 ? "var(--warning)" : "var(--success)");
      const srvText = v.km_to_service <= 0
        ? `Overdue ${fmtNum(Math.abs(v.km_to_service))} km`
        : `${fmtNum(v.km_to_service)} km left`;
      const canDelete = state.vehicles.length > 1 && (v.record_count || 0) === 0;
      return `
        <div class="fleet-card ${isFiltered ? "active-filter" : ""}">
          <div class="fleet-card-head">
            <div>
              <div class="fleet-card-title">
                <span>${esc(v.name)}</span>
                ${v.reg_no ? `<span class="veh-pill">${esc(v.reg_no)}</span>` : ""}
                ${vehicleStatusBadge(v.status || "Active")}
              </div>
              <div class="fleet-card-sub">${esc(v.model || "—")} · ${v.seating_capacity || 17}-Seater ${esc(v.fuel_type || "Diesel")} · Tank ${fmtNum(v.tank_capacity || 70)} L</div>
            </div>
            <div class="fleet-card-actions">
              <button type="button" class="btn btn-secondary btn-sm" onclick="window._selectVehicle(${v.id})">View Dashboard</button>
              <button type="button" class="btn btn-soft btn-sm" onclick="window._editVehicle(${v.id})">Edit</button>
              ${state.vehicles.length > 1
                ? `<button type="button" class="btn-icon danger" title="${canDelete ? "Delete unused vehicle" : `Has ${v.record_count} linked record(s) — set Inactive instead`}" onclick="window._deleteVehicle(${v.id})">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
                  </button>`
                : ""}
            </div>
          </div>
          <div class="fleet-card-stats">
            <div><div class="fleet-stat-label">Odometer</div><div class="fleet-stat-val">${fmtNum(v.current_odometer || 0)} km</div></div>
            <div><div class="fleet-stat-label">Service Due</div><div class="fleet-stat-val" style="color:${srvColor}">${srvText}</div></div>
            <div><div class="fleet-stat-label">Records</div><div class="fleet-stat-val">${v.booking_count || 0} trips · ${v.fuel_count || 0} fuel</div></div>
            <div><div class="fleet-stat-label">Permit / Ins.</div><div class="fleet-stat-val" style="font-size:11.5px">${esc(v.permit_expiry || "—")} / ${esc(v.insurance_expiry || "—")}</div></div>
            ${v.active_loan_emi > 0
              ? `<div><div class="fleet-stat-label">Active Loan EMI</div><div class="fleet-stat-val" style="color:var(--indigo)">${fmtINR(v.active_loan_emi)}/mo · ${v.active_loan_pending_emis} left</div></div>`
              : ""}
          </div>
        </div>
      `;
    }).join("");
  }

  function openVehicleModal(v = null) {
    const f = $("#vehicleModalForm");
    f.reset();
    f.elements.id.value = v ? v.id : "";
    $("#vehicleModalTitle").textContent = v ? `Edit Vehicle — ${v.reg_no || v.name}` : "Add New Vehicle";
    if (v) {
      ["name","model","reg_no","status","seating_capacity","fuel_type","opening_odometer",
       "tank_capacity","service_interval_km","last_service_km","insurance_expiry",
       "fitness_expiry","permit_expiry","puc_expiry","tax_expiry","notes"
      ].forEach((k) => { if (f.elements[k]) f.elements[k].value = v[k] ?? ""; });
    } else {
      f.elements.status.value = "Active";
      f.elements.seating_capacity.value = 17;
      f.elements.fuel_type.value = "Diesel";
      f.elements.opening_odometer.value = 0;
      f.elements.tank_capacity.value = 70;
      f.elements.service_interval_km.value = 10000;
      f.elements.last_service_km.value = 0;
    }
    openModal("vehicleModal");
  }

  async function loadSettings() {
    const [list, h, auth] = await Promise.all([
      api("/api/vehicles"),
      api("/api/health"),
      api("/api/auth/status"),
    ]);
    state.vehicles = Array.isArray(list) ? list : [];
    populateVehicleSelects();
    updateSidebarVehicleChip();
    renderFleetList();
    $("#dbPathLabel").textContent = h.db_path || (h.db_engine === "mongodb" ? "MongoDB Atlas (MONGODB_URI)" : "data/store.json");
    const dbEngineEl = $("#dbEngineLabel");
    if (dbEngineEl) dbEngineEl.textContent = h.db_engine === "mongodb" ? "MongoDB Atlas (Cloud)" : "Local JSON Store (data/store.json)";
    const dbText = $("#dbStatusText");
    if (dbText) dbText.textContent = h.db_engine === "mongodb" ? "MongoDB Connected" : "Local Store Connected";
    if (auth && auth.user) {
      state.user = auth.user;
      state.activeSessions = auth.active_sessions || 1;
      updateAccountUI();
    }
  }

  /* ---------- Loans & EMIs ---------- */
  function calcEmiClient(P, annualRatePct, months) {
    P = Math.max(0, Number(P) || 0);
    months = Math.max(0, Math.trunc(Number(months) || 0));
    if (P <= 0 || months <= 0) return 0;
    const r = Math.max(0, Number(annualRatePct) || 0) / 12 / 100;
    if (r === 0) return Math.round((P / months) * 100) / 100;
    const f = (1 + r) ** months;
    return Math.round(((P * r * f) / (f - 1)) * 100) / 100;
  }

  function calcRemainingInterestClient(P, annualRatePct, months, fixedEmi) {
    let bal = Math.max(0, Number(P) || 0);
    const N = Math.max(0, Math.trunc(Number(months) || 0));
    if (bal <= 0 || N <= 0) return 0;
    const r = Math.max(0, Number(annualRatePct) || 0) / 12 / 100;
    const emi = fixedEmi > 0 ? Number(fixedEmi) : calcEmiClient(bal, annualRatePct, N);
    let totInt = 0;
    for (let i = 0; i < N && bal > 0.01; i++) {
      const intr = bal * r;
      const prin = emi - intr;
      if (prin <= 0) break;
      totInt += intr;
      if (i === N - 1 || prin >= bal) break;
      bal -= prin;
    }
    return Math.round(totInt * 100) / 100;
  }

  function calcReducedTenureClient(P, annualRatePct, emi) {
    if (P <= 0.01) return 0;
    if (emi <= 0) return 1;
    const r = Math.max(0, Number(annualRatePct) || 0) / 12 / 100;
    if (r === 0) return Math.max(1, Math.ceil(P / emi));
    if (emi <= P * r) return Math.max(1, Math.ceil(P / Math.max(1, emi)));
    return Math.max(1, Math.ceil(-Math.log(1 - (r * P) / emi) / Math.log(1 + r)));
  }

  function updateLoanCalc() {
    const P = parseFloat($("#lPrincipal").value) || 0;
    const rate = parseFloat($("#lRate").value) || 0;
    const months = parseInt($("#lTenure").value, 10) || 0;
    const emi = calcEmiClient(P, rate, months);
    const totalPay = emi * months;
    const totalInt = Math.max(0, totalPay - P);
    $("#lCalcEmi").textContent = fmtINR(emi);
    $("#lCalcInterest").textContent = fmtINR(totalInt);
    $("#lCalcTotal").textContent = fmtINR(totalPay);
    $("#lCalcType").textContent = $("#lInterestType").value || "Fixed";
  }

  async function loadLoans() {
    const data = await api(`/api/loans${queryString()}`);
    const rows = data.loans || [];
    const s = data.summary || {};
    state.loans = rows;

    $("#loansSummary").innerHTML = `
      <div class="mini-stat"><div class="mini-stat-label">Active Loans</div><div class="mini-stat-value">${s.active_loans || 0}</div><div class="mini-stat-sub">${s.closed_loans || 0} closed</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Outstanding Principal</div><div class="mini-stat-value" style="color:var(--danger)">${fmtINR(s.total_outstanding_principal || 0)}</div><div class="mini-stat-sub">Interest paid: ${fmtINR(s.total_interest_paid || 0)}</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Monthly EMI Total</div><div class="mini-stat-value" style="color:var(--indigo)">${fmtINR(s.total_monthly_emi || 0)}</div><div class="mini-stat-sub">${s.next_emi_due_date ? `Next due: ${s.next_emi_due_date}` : "No pending EMIs"}</div></div>
      <div class="mini-stat"><div class="mini-stat-label">Pending EMIs</div><div class="mini-stat-value" style="color:var(--warning)">${s.total_pending_emis || 0}</div><div class="mini-stat-sub">${s.total_paid_emis || 0} paid · ${s.total_part_payments > 0 ? `Prepaid ${fmtINR(s.total_part_payments)}` : "Track mid-loan prepayments"}</div></div>
    `;

    const el = $("#loansList");
    if (!rows.length) {
      el.innerHTML = `<div class="empty-state" style="grid-column:1/-1">No vehicle loans added yet. Click <strong>+ Add Vehicle Loan</strong> to track EMIs, fixed/floating interest rates, and mid-loan part-payments.</div>`;
      return;
    }

    el.innerHTML = rows.map((l) => {
      const isClosed = (l.status || "Active") === "Closed";
      const isFloat = l.interest_type === "Floating";
      const dueBadge = isClosed
        ? `<span class="badge badge-success">Closed</span>`
        : l.is_overdue
          ? `<span class="badge badge-danger">Overdue ${Math.abs(l.days_to_due)}d (${esc(l.next_due_date)})</span>`
          : l.is_due_soon
            ? `<span class="badge badge-warning">Due ${l.days_to_due === 0 ? "today" : `in ${l.days_to_due}d`} (${esc(l.next_due_date)})</span>`
            : `<span class="badge badge-info">Next: ${esc(l.next_due_date)}</span>`;
      const rateBadge = isFloat
        ? `<span class="badge badge-warning">Floating ${l.interest_rate}% p.a.</span>`
        : `<span class="badge badge-teal">Fixed ${l.interest_rate}% p.a.</span>`;
      const fillCls = isClosed ? "" : (l.repaid_pct < 25 ? "warn" : "");

      return `
        <div class="loan-card ${isFloat ? "floating" : ""} ${isClosed ? "closed" : ""}">
          <div class="loan-card-head">
            <div>
              <div class="loan-card-title">
                <span>${esc(l.lender_name)}</span>
                ${l.vehicle_reg_no || l.vehicle_name ? `<span class="veh-pill">${esc(l.vehicle_reg_no || l.vehicle_name)}</span>` : ""}
              </div>
              <div class="loan-card-sub">${esc(l.loan_type)}${l.loan_account_no ? ` · A/c: ${esc(l.loan_account_no)}` : ""}</div>
            </div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">
              ${rateBadge}
              ${dueBadge}
            </div>
          </div>

          <div class="loan-emi-box">
            <div>
              <div style="font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase">${isClosed ? "Final Status" : "Current Monthly EMI"}</div>
              <div class="loan-emi-amt">${isClosed ? "Paid Off" : `${fmtINR(l.current_emi)}<span style="font-size:12px;font-weight:600;color:var(--text-muted)">/mo</span>`}</div>
            </div>
            <div style="text-align:right">
              ${l.emi_reduced_by > 1 ? `<div class="loan-emi-saved">↓ ${fmtINR(l.emi_reduced_by)}/mo lower</div>` : ""}
              <div style="font-size:12px;color:var(--text-muted);margin-top:3px">
                <strong>${l.remaining_tenure_months}</strong> pending · ${l.paid_emis_count} paid
              </div>
            </div>
          </div>

          <div>
            <div style="display:flex;justify-content:space-between;font-size:12px">
              <span>Principal Repaid: <strong>${fmtINR(l.total_principal_paid)}</strong> / ${fmtINR(l.principal_amount)}</span>
              <strong>${l.repaid_pct}%</strong>
            </div>
            <div class="progress-track"><div class="progress-fill ${fillCls}" style="width:${l.repaid_pct}%"></div></div>
          </div>

          <div class="loan-stats-grid">
            <div><div class="fleet-stat-label">Outstanding Principal</div><div class="fleet-stat-val" style="color:${isClosed ? "var(--success)" : "var(--danger)"}">${fmtINR(l.outstanding_principal)}</div></div>
            <div><div class="fleet-stat-label">Interest Paid / Est. Left</div><div class="fleet-stat-val">${fmtINR(l.total_interest_paid)} / ${fmtINR(l.estimated_remaining_interest)}</div></div>
            <div><div class="fleet-stat-label">Original EMI</div><div class="fleet-stat-val">${fmtINR(l.original_emi)}/mo (${l.tenure_months} mo)</div></div>
            <div><div class="fleet-stat-label">Lump-Sum Prepaid</div><div class="fleet-stat-val" style="color:${l.part_payments_total > 0 ? "var(--success)" : "var(--text-muted)"}">${fmtINR(l.part_payments_total)}</div></div>
          </div>

          <div class="loan-actions">
            ${!isClosed ? `<button type="button" class="btn btn-primary btn-sm" onclick="window._openPayEmi(${l.id})">Pay EMI</button>` : ""}
            ${!isClosed ? `<button type="button" class="btn btn-soft btn-sm" onclick="window._openPartPay(${l.id})">Part-Payment (Reduce EMI)</button>` : ""}
            ${!isClosed && isFloat ? `<button type="button" class="btn btn-secondary btn-sm" onclick="window._openUpdateRate(${l.id})">Update Rate</button>` : ""}
            <button type="button" class="btn btn-secondary btn-sm" onclick="window._openLoanSchedule(${l.id})">Schedule &amp; History</button>
            <button type="button" class="btn-icon" title="Edit Loan" onclick="window._editLoan(${l.id})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
            <button type="button" class="btn-icon danger" title="Delete Loan" onclick="window._deleteLoan(${l.id})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
            </button>
          </div>
        </div>
      `;
    }).join("");
  }

  function openLoanModal(loan = null) {
    const f = $("#loanForm");
    f.reset();
    populateVehicleSelects();
    f.elements.id.value = loan ? loan.id : "";
    f.elements.vehicle_id.value = loan ? loan.vehicle_id : defaultModalVehicleId();
    $("#loanModalTitle").textContent = loan ? `Edit Loan — ${loan.lender_name}` : "Add Vehicle Loan";
    f.elements.start_date.value = loan ? loan.start_date : todayIso();
    if (loan) {
      ["lender_name","loan_account_no","loan_type","interest_type","principal_amount",
       "interest_rate","tenure_months","emi_due_day","notes"
      ].forEach((k) => { if (f.elements[k]) f.elements[k].value = loan[k] ?? ""; });
    } else {
      f.elements.tenure_months.value = 60;
      f.elements.emi_due_day.value = 5;
      f.elements.interest_rate.value = 9.5;
    }
    updateLoanCalc();
    openModal("loanModal");
  }

  function updatePartPayPreview() {
    const lid = Number($("#partPayForm").elements.loan_id.value);
    const loan = state.loans.find((x) => Number(x.id) === lid);
    if (!loan) return;
    const extra = Math.max(0, parseFloat($("#ppAmount").value) || 0);
    const strat = $("#ppStrategy").value;
    const P = Number(loan.outstanding_principal) || 0;
    const rate = Number(loan.interest_rate) || 0;
    const rem = Number(loan.remaining_tenure_months) || 0;
    const oldEmi = Number(loan.current_emi) || calcEmiClient(P, rate, rem);
    const oldInt = calcRemainingInterestClient(P, rate, rem, oldEmi);
    const newP = Math.max(0, P - extra);

    if (extra <= 0) {
      $("#ppNewBal").textContent = fmtINR(P);
      $("#ppNewEmi").textContent = fmtINR(oldEmi);
      $("#ppEmiSaved").textContent = "—";
      $("#ppIntSaved").textContent = "—";
      return;
    }
    if (newP <= 0.01) {
      $("#ppNewBal").textContent = "₹0 (Closed!)";
      $("#ppNewEmi").textContent = "₹0/mo";
      $("#ppEmiSaved").textContent = `${fmtINR(oldEmi)}/mo`;
      $("#ppIntSaved").textContent = fmtINR(oldInt);
      return;
    }
    if (strat === "reduce_emi") {
      const newEmi = calcEmiClient(newP, rate, Math.max(1, rem));
      const newInt = calcRemainingInterestClient(newP, rate, rem, newEmi);
      $("#ppNewBal").textContent = fmtINR(newP);
      $("#ppNewEmi").textContent = `${fmtINR(newEmi)}/mo`;
      $("#ppEmiSaved").textContent = `${fmtINR(Math.max(0, oldEmi - newEmi))}/mo`;
      $("#ppIntSaved").textContent = fmtINR(Math.max(0, oldInt - newInt));
    } else {
      const newRem = calcReducedTenureClient(newP, rate, oldEmi);
      const newInt = calcRemainingInterestClient(newP, rate, newRem, oldEmi);
      $("#ppNewBal").textContent = fmtINR(newP);
      $("#ppNewEmi").textContent = `${newRem} mo left (${Math.max(0, rem - newRem)} saved)`;
      $("#ppEmiSaved").textContent = "EMI unchanged";
      $("#ppIntSaved").textContent = fmtINR(Math.max(0, oldInt - newInt));
    }
  }

  function updateRatePreview() {
    const lid = Number($("#rateForm").elements.loan_id.value);
    const loan = state.loans.find((x) => Number(x.id) === lid);
    if (!loan) return;
    const newRate = parseFloat($("#rmNewRate").value);
    $("#rmOldEmi").textContent = `${fmtINR(loan.current_emi)}/mo`;
    if (isNaN(newRate) || newRate < 0) {
      $("#rmNewEmi").textContent = "—";
      return;
    }
    const newEmi = calcEmiClient(loan.outstanding_principal, newRate, Math.max(1, loan.remaining_tenure_months));
    const diff = newEmi - Number(loan.current_emi);
    const tag = diff > 0 ? ` (+${fmtINR(diff)})` : (diff < 0 ? ` (-${fmtINR(Math.abs(diff))})` : "");
    $("#rmNewEmi").textContent = `${fmtINR(newEmi)}/mo${tag}`;
  }

  window._editLoan = (id) => {
    const loan = state.loans.find((x) => Number(x.id) === Number(id));
    if (loan) openLoanModal(loan);
  };

  window._deleteLoan = async (id) => {
    if (!confirm("Delete this loan and its payment history?\n(Expenses already logged in Expenses tab will remain unless deleted there.)")) return;
    try {
      await api(`/api/loans/${id}`, { method: "DELETE" });
      toast("Loan deleted.", "info");
      await refreshAll();
    } catch (err) { toast(err.message, "error"); }
  };

  window._openPayEmi = (id) => {
    const loan = state.loans.find((x) => Number(x.id) === Number(id));
    if (!loan) return;
    const f = $("#payEmiForm");
    f.reset();
    f.elements.loan_id.value = loan.id;
    f.elements.date.value = todayIso();
    f.elements.amount.value = loan.current_emi;
    f.elements.log_expense.checked = true;
    const estInt = Math.round(Number(loan.outstanding_principal) * (Number(loan.interest_rate) / 12 / 100));
    $("#payEmiTitle").textContent = `Pay EMI #${Number(loan.paid_emis_count) + 1} — ${loan.lender_name}`;
    $("#payEmiInfo").innerHTML = `
      <span>Outstanding: <strong>${fmtINR(loan.outstanding_principal)}</strong></span>
      <span>Pending: <strong>${loan.remaining_tenure_months} EMIs</strong></span>
      <span>Est. Interest: <strong>${fmtINR(estInt)}</strong></span>
    `;
    openModal("payEmiModal");
  };

  window._openPartPay = (id) => {
    const loan = state.loans.find((x) => Number(x.id) === Number(id));
    if (!loan) return;
    const f = $("#partPayForm");
    f.reset();
    f.elements.loan_id.value = loan.id;
    f.elements.date.value = todayIso();
    f.elements.strategy.value = "reduce_emi";
    f.elements.log_expense.checked = true;
    $("#partPayTitle").textContent = `Part-Payment — ${loan.lender_name}`;
    $("#partPayInfo").innerHTML = `
      <span>Outstanding: <strong>${fmtINR(loan.outstanding_principal)}</strong></span>
      <span>Current EMI: <strong>${fmtINR(loan.current_emi)}/mo</strong></span>
      <span>Rate: <strong>${loan.interest_rate}% (${esc(loan.interest_type)})</strong></span>
    `;
    updatePartPayPreview();
    openModal("partPayModal");
  };

  window._openUpdateRate = (id) => {
    const loan = state.loans.find((x) => Number(x.id) === Number(id));
    if (!loan) return;
    const f = $("#rateForm");
    f.reset();
    f.elements.loan_id.value = loan.id;
    f.elements.date.value = todayIso();
    f.elements.new_rate.value = loan.interest_rate;
    $("#rateModalTitle").textContent = `Update Floating Rate — ${loan.lender_name}`;
    $("#rateModalInfo").innerHTML = `
      <span>Current Rate: <strong>${loan.interest_rate}% p.a.</strong></span>
      <span>Outstanding: <strong>${fmtINR(loan.outstanding_principal)}</strong></span>
      <span>Pending: <strong>${loan.remaining_tenure_months} mo</strong></span>
    `;
    updateRatePreview();
    openModal("rateModal");
  };

  window._openLoanSchedule = async (id) => {
    try {
      const data = await api(`/api/loans/${id}`);
      const l = data.loan;
      $("#loanSchedTitle").textContent = `${l.lender_name} — ${l.vehicle_reg_no || l.vehicle_name}`;
      $("#loanSchedSub").textContent = `${l.loan_type} · ${l.interest_type} ${l.interest_rate}% p.a. · ${l.remaining_tenure_months} pending / ${l.paid_emis_count} paid`;

      // Pending schedule tab
      const sched = data.pending_schedule || [];
      $("#loanTabPending").innerHTML = sched.length === 0
        ? `<div class="empty-state">Loan is fully paid off — no pending EMIs remaining!</div>`
        : `<table><thead><tr>
            <th>EMI #</th><th>Due Date</th><th class="num">Opening (₹)</th>
            <th class="num">EMI (₹)</th><th class="num">Principal (₹)</th>
            <th class="num">Interest (₹)</th><th class="num">Closing (₹)</th>
          </tr></thead><tbody>
            ${sched.map((r) => `
              <tr>
                <td>#${r.emi_number}</td>
                <td>${esc(r.due_date)}</td>
                <td class="num">${fmtINR(r.opening_balance)}</td>
                <td class="num"><strong>${fmtINR(r.emi_amount)}</strong></td>
                <td class="num" style="color:var(--success)">${fmtINR(r.principal_component)}</td>
                <td class="num" style="color:var(--warning)">${fmtINR(r.interest_component)}</td>
                <td class="num">${fmtINR(r.closing_balance)}</td>
              </tr>
            `).join("")}
          </tbody></table>`;

      // History tab
      const hist = data.payments || [];
      $("#loanTabHistory").innerHTML = hist.length === 0
        ? `<div class="empty-state">No EMI payments or part-payments recorded yet.</div>`
        : `<table><thead><tr>
            <th>Date</th><th>Type</th><th class="num">Paid (₹)</th>
            <th class="num">Principal / Interest</th><th class="num">Balance After</th>
            <th>EMI Change / Notes</th><th class="num">Undo</th>
          </tr></thead><tbody>
            ${hist.map((p) => {
              const typeBadge = p.payment_type === "EMI"
                ? `<span class="badge badge-indigo">EMI</span>`
                : p.payment_type === "Part-Payment"
                  ? `<span class="badge badge-success">Part-Payment</span>`
                  : p.payment_type === "Foreclosure"
                    ? `<span class="badge badge-teal">Foreclosure</span>`
                    : `<span class="badge badge-warning">Rate Change</span>`;
              const emiInfo = p.payment_type === "Rate Change"
                ? `${p.old_rate}% → ${p.new_rate}% (EMI ${fmtINR(p.old_emi)} → ${fmtINR(p.new_emi)})`
                : (p.old_emi !== p.new_emi ? `EMI ${fmtINR(p.old_emi)} → ${fmtINR(p.new_emi)}` : (p.notes || p.payment_mode || ""));
              return `
                <tr>
                  <td>${esc(p.date)}</td>
                  <td>${typeBadge}</td>
                  <td class="num"><strong>${p.amount > 0 ? fmtINR(p.amount) : "—"}</strong></td>
                  <td class="num">${p.payment_type === "Rate Change" ? "—" : `${fmtINR(p.principal_component)} / ${fmtINR(p.interest_component)}`}</td>
                  <td class="num">${fmtINR(p.balance_after)}</td>
                  <td style="font-size:12px">${esc(emiInfo)}${p.reference_no ? `<div class="cell-sub">Ref: ${esc(p.reference_no)}</div>` : ""}</td>
                  <td class="num">
                    <button type="button" class="btn-icon danger" title="Undo entry" onclick="window._deleteLoanPayment(${l.id}, ${p.id})">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
                    </button>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody></table>`;

      // Reset to Pending tab
      $$("[data-loan-tab]").forEach((b) => b.classList.toggle("active", b.dataset.loanTab === "pending"));
      $("#loanTabPending").style.display = "block";
      $("#loanTabHistory").style.display = "none";
      openModal("loanScheduleModal");
    } catch (err) { toast(err.message, "error"); }
  };

  window._deleteLoanPayment = async (loanId, paymentId) => {
    if (!confirm("Undo this loan entry and recalculate pending EMIs & balance?")) return;
    try {
      await api(`/api/loans/${loanId}/payments/${paymentId}`, { method: "DELETE" });
      toast("Entry removed and loan recalculated.", "info");
      await refreshAll();
      await window._openLoanSchedule(loanId);
    } catch (err) { toast(err.message, "error"); }
  };

  /* ---------- Modal Forms ---------- */
  function updateBookingCalc() {
    const skm = parseFloat($("#bStartKm").value);
    const ekm = parseFloat($("#bEndKm").value);
    let totalKm = parseFloat($("#bTotalKm").value) || 0;
    if (!isNaN(skm) && !isNaN(ekm) && ekm >= skm) {
      totalKm = Math.round((ekm - skm) * 10) / 10;
      $("#bTotalKm").value = totalKm;
    }

    const rtype = $("#bRateType").value;
    const rval = parseFloat($("#bRateValue").value) || 0;
    if (rtype === "Per KM" && rval > 0 && totalKm > 0) {
      $("#bBaseFare").value = Math.round(rval * totalKm);
    }

    const base = parseFloat($("#bBaseFare").value) || 0;
    const extra = parseFloat($("#bExtra").value) || 0;
    const disc = parseFloat($("#bDiscount").value) || 0;
    const adv = parseFloat($("#bAdvance").value) || 0;
    const total = Math.max(0, base + extra - disc);
    const bal = Math.max(0, total - adv);

    $("#calcKm").textContent = `${fmtNum(totalKm, 1)} km`;
    $("#calcTotal").textContent = fmtINR(total);
    $("#calcPaid").textContent = fmtINR(adv);
    $("#calcBalance").textContent = fmtINR(bal);
  }

  function openBookingModal(row = null) {
    const f = $("#bookingForm");
    f.reset();
    populateVehicleSelects();
    f.elements.id.value = row ? row.id : "";
    f.elements.vehicle_id.value = row ? row.vehicle_id : defaultModalVehicleId();
    $("#bookingModalTitle").textContent = row ? `Edit Booking ${row.booking_code}` : "New Travel Booking";
    const t = todayIso();
    f.elements.booking_date.value = row ? row.booking_date : t;
    f.elements.trip_start_date.value = row ? row.trip_start_date : t;
    f.elements.trip_end_date.value = row ? (row.trip_end_date || "") : t;
    if (row) {
      ["customer_name","customer_phone","pickup_location","drop_location","trip_type","passengers",
       "driver_name","rate_type","rate_value","start_km","end_km","total_km","base_fare",
       "extra_charges","discount","advance_paid","payment_mode","status","booking_code","notes"
      ].forEach((k) => { if (f.elements[k]) f.elements[k].value = row[k] ?? ""; });
    } else {
      const veh = getVehicleById(f.elements.vehicle_id.value);
      if (veh && veh.current_odometer) f.elements.start_km.placeholder = `Current: ${veh.current_odometer}`;
    }
    updateBookingCalc();
    openModal("bookingModal");
  }

  function openFuelModal(row = null) {
    const f = $("#fuelForm");
    f.reset();
    populateVehicleSelects();
    f.elements.id.value = row ? row.id : "";
    f.elements.vehicle_id.value = row ? row.vehicle_id : defaultModalVehicleId();
    $("#fuelModalTitle").textContent = row ? "Edit Diesel Fueling" : "Add Diesel Fueling";
    f.elements.date.value = row ? row.date : todayIso();
    if (row) {
      f.elements.odometer.value = row.odometer;
      f.elements.liters.value = row.liters;
      f.elements.rate_per_liter.value = row.rate_per_liter;
      f.elements.total_cost.value = row.total_cost;
      f.elements.full_tank.checked = Number(row.full_tank) === 1;
      f.elements.station.value = row.station || "";
      f.elements.payment_mode.value = row.payment_mode || "UPI";
      f.elements.filled_by.value = row.filled_by || "";
      f.elements.notes.value = row.notes || "";
    } else {
      f.elements.full_tank.checked = true;
      const veh = getVehicleById(f.elements.vehicle_id.value);
      if (veh && veh.current_odometer) f.elements.odometer.placeholder = `Latest: ${veh.current_odometer} km`;
      f.elements.rate_per_liter.value = "90.80";
    }
    openModal("fuelModal");
  }

  async function openExpenseModal(row = null) {
    const f = $("#expenseForm");
    f.reset();
    populateVehicleSelects();
    f.elements.id.value = row ? row.id : "";
    f.elements.vehicle_id.value = row ? row.vehicle_id : defaultModalVehicleId();
    $("#expenseModalTitle").textContent = row ? "Edit Expense" : "Add Expense";
    f.elements.date.value = row ? row.date : todayIso();

    // Populate booking dropdown
    try {
      const bookings = await api("/api/bookings");
      const sel = $("#expenseBookingSelect");
      sel.innerHTML = `<option value="">None (General Expense)</option>` +
        bookings.slice(0, 40).map((b) =>
          `<option value="${b.id}">${esc(b.booking_code)} — ${esc(b.customer_name)}${b.vehicle_reg_no ? " [" + esc(b.vehicle_reg_no) + "]" : ""} (${esc(b.trip_start_date)})</option>`
        ).join("");
    } catch (_) {}

    if (row) {
      f.elements.amount.value = row.amount;
      f.elements.category.value = row.category;
      f.elements.vendor.value = row.vendor || "";
      f.elements.payment_mode.value = row.payment_mode || "Cash";
      f.elements.odometer.value = row.odometer ?? "";
      f.elements.booking_id.value = row.booking_id ?? "";
      f.elements.notes.value = row.notes || "";
    }
    openModal("expenseModal");
  }

  function openKmModal(row = null) {
    const f = $("#kmForm");
    f.reset();
    populateVehicleSelects();
    f.elements.id.value = row ? row.id : "";
    f.elements.vehicle_id.value = row ? row.vehicle_id : defaultModalVehicleId();
    $("#kmModalTitle").textContent = row ? "Edit KM Log" : "Log Kilometer Running";
    f.elements.date.value = row ? row.date : todayIso();
    if (row) {
      f.elements.start_km.value = row.start_km;
      f.elements.end_km.value = row.end_km;
      f.elements.purpose.value = row.purpose;
      f.elements.driver_name.value = row.driver_name || "";
      f.elements.notes.value = row.notes || "";
      $("#kDistPreview").value = `${fmtNum(row.end_km - row.start_km, 1)} km`;
    } else {
      const veh = getVehicleById(f.elements.vehicle_id.value);
      if (veh && veh.current_odometer) f.elements.start_km.value = veh.current_odometer;
      $("#kDistPreview").value = "0 km";
    }
    openModal("kmModal");
  }

  function formToObj(form) {
    const obj = {};
    new FormData(form).forEach((val, key) => { obj[key] = val; });
    return obj;
  }

  /* ---------- Global Row Actions ---------- */
  window._selectVehicle = async (id) => {
    state.selectedVehicleId = String(id);
    localStorage.setItem("traveller_vehicle_filter", state.selectedVehicleId);
    const sel = $("#globalVehicleFilter");
    if (sel) sel.value = state.selectedVehicleId;
    updateSidebarVehicleChip();
    await switchView("dashboard");
  };

  window._editVehicle = (id) => {
    const v = state.vehicles.find((x) => Number(x.id) === Number(id));
    if (v) openVehicleModal(v);
  };

  window._deleteVehicle = async (id) => {
    const v = state.vehicles.find((x) => Number(x.id) === Number(id));
    if (!v) return;
    if ((v.record_count || 0) > 0) {
      toast(`Cannot delete: ${v.record_count} record(s) linked. Edit and set status to Inactive instead.`, "error");
      return;
    }
    if (!confirm(`Delete vehicle "${v.name}${v.reg_no ? " (" + v.reg_no + ")" : ""}" permanently?`)) return;
    try {
      await api(`/api/vehicles/${id}`, { method: "DELETE" });
      toast("Vehicle deleted.", "info");
      await refreshAll();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  window._editBooking = async (id) => {
    const row = state.bookings.find((b) => b.id === id) || await api(`/api/bookings/${id}`);
    openBookingModal(row);
  };

  window._markPaid = async (id) => {
    try {
      await api(`/api/bookings/${id}/mark-paid`, { method: "POST", body: JSON.stringify({ payment_mode: "UPI" }) });
      toast("Booking marked as Paid!", "success");
      await refreshAll();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  window._printBooking = async (id) => {
    try {
      const b = await api(`/api/bookings/${id}`);
      const v = getVehicleById(b.vehicle_id) || {};
      const vName = b.vehicle_name || v.name || "TravellerLedger Travels";
      const vModel = b.vehicle_model || v.model || "";
      const vReg = b.vehicle_reg_no || v.reg_no || "—";
      $("#invoiceContent").innerHTML = `
        <div class="invoice-sheet">
          <div class="invoice-top">
            <div>
              <h2 style="margin:0;font-size:20px">${esc(vName)}</h2>
              <div style="color:#475569;font-size:12.5px">${vModel ? esc(vModel) + " · " : ""}Reg: <strong>${esc(vReg)}</strong></div>
            </div>
            <div style="text-align:right">
              <div style="font-size:12px;color:#64748b;font-weight:700">DUTY SLIP / INVOICE</div>
              <div style="font-size:17px;font-weight:800">${esc(b.booking_code)}</div>
              <div style="font-size:12px;color:#64748b">Date: ${esc(b.booking_date)}</div>
            </div>
          </div>

          <div class="invoice-grid">
            <div class="invoice-box">
              <div style="font-size:11px;font-weight:700;color:#64748b;margin-bottom:4px">BILLED TO</div>
              <div style="font-weight:700;font-size:14px">${esc(b.customer_name)}</div>
              <div>${esc(b.customer_phone || "")}</div>
              <div style="margin-top:6px">Passengers: <strong>${b.passengers}</strong></div>
            </div>
            <div class="invoice-box">
              <div style="font-size:11px;font-weight:700;color:#64748b;margin-bottom:4px">TRIP DETAILS</div>
              <div>Route: <strong>${esc(b.pickup_location || "—")} → ${esc(b.drop_location || "—")}</strong></div>
              <div>Dates: <strong>${esc(b.trip_start_date)}${b.trip_end_date && b.trip_end_date !== b.trip_start_date ? " to " + esc(b.trip_end_date) : ""}</strong></div>
              <div>Driver: <strong>${esc(b.driver_name || "—")}</strong></div>
              <div>Odometer: <strong>${b.start_km ?? "—"} → ${b.end_km ?? "—"} (${fmtNum(b.total_km)} km)</strong></div>
            </div>
          </div>

          <table style="border:1px solid #e2e8f0;margin-bottom:16px">
            <thead>
              <tr><th>Description</th><th class="num">Amount (₹)</th></tr>
            </thead>
            <tbody>
              <tr><td>Base Fare (${esc(b.rate_type)}${b.rate_value > 0 ? ` @ ${fmtINR(b.rate_value)}` : ""})</td><td class="num">${fmtINR(b.base_fare, 2)}</td></tr>
              <tr><td>Extra Charges (Toll / Parking / Driver Bata)</td><td class="num">${fmtINR(b.extra_charges, 2)}</td></tr>
              ${b.discount > 0 ? `<tr><td>Discount</td><td class="num">-${fmtINR(b.discount, 2)}</td></tr>` : ""}
              <tr style="background:#f8fafc;font-weight:800;font-size:15px"><td>Total Amount</td><td class="num">${fmtINR(b.total_amount, 2)}</td></tr>
              <tr><td>Advance / Paid (${esc(b.payment_mode)})</td><td class="num" style="color:#059669">${fmtINR(b.advance_paid, 2)}</td></tr>
              <tr style="font-weight:800"><td>Balance Payable</td><td class="num" style="color:${b.balance_amount > 0 ? "#dc2626" : "#059669"}">${fmtINR(b.balance_amount, 2)}</td></tr>
            </tbody>
          </table>
          ${b.notes ? `<div style="font-size:12px;color:#475569;margin-bottom:14px"><strong>Notes:</strong> ${esc(b.notes)}</div>` : ""}
          <div style="display:flex;justify-content:space-between;margin-top:34px;font-size:12px;color:#475569">
            <div>Customer Signature</div>
            <div>Authorized Signatory</div>
          </div>
        </div>
      `;
      openModal("invoiceModal");
    } catch (err) {
      toast(err.message, "error");
    }
  };

  window._editFuel = (id) => {
    const row = state.fuelings.find((f) => f.id === id);
    if (row) openFuelModal(row);
  };

  window._editExpense = (id) => {
    const row = state.expenses.find((e) => e.id === id);
    if (row) openExpenseModal(row);
  };

  window._editKm = async (id) => {
    const logs = await api("/api/odometer-logs");
    const row = logs.find((o) => o.id === id);
    if (row) openKmModal(row);
  };

  window._deleteRecord = async (resource, id) => {
    if (!confirm("Delete this entry permanently from the database?")) return;
    try {
      await api(`/api/${resource}/${id}`, { method: "DELETE" });
      toast("Entry deleted.", "info");
      await refreshAll();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  async function handleClearData() {
    if (!confirm("Clear ALL bookings, fuelings, expenses, and KM logs?\n(Your vehicle profile stays intact so you can start entering real business data.)")) return;
    try {
      await api("/api/clear-data", { method: "POST", body: JSON.stringify({}) });
      toast("All entries cleared! Ready for your real data.", "success");
      await refreshAll();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  /* ---------- Event Binding ---------- */
  function bindEvents() {
    // Populate categories
    $("#expenseCategoryFilter").innerHTML = `<option value="All">All Categories</option>` +
      EXPENSE_CATEGORIES.map((c) => `<option>${esc(c)}</option>`).join("");
    $("#expenseCategorySelect").innerHTML = EXPENSE_CATEGORIES.map((c) => `<option>${esc(c)}</option>`).join("");

    // Sidebar navigation
    $$(".nav-item").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));
    document.body.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-goto]");
      if (btn && !btn.classList.contains("alert-item")) switchView(btn.dataset.goto);
      const closeBtn = e.target.closest("[data-close]");
      if (closeBtn) closeModal(closeBtn.dataset.close);
    });
    $("#menuBtn").addEventListener("click", () => {
      $("#sidebar").classList.add("open");
      $("#sidebarOverlay").classList.add("open");
    });
    $("#sidebarOverlay").addEventListener("click", closeSidebar);

    // Close modals on backdrop click or Escape
    $$(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => { if (e.target === bd) bd.classList.remove("open"); });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") $$(".modal-backdrop.open").forEach((m) => m.classList.remove("open"));
    });

    // Global vehicle filter
    $("#globalVehicleFilter").addEventListener("change", async (e) => {
      state.selectedVehicleId = e.target.value || "all";
      localStorage.setItem("traveller_vehicle_filter", state.selectedVehicleId);
      state.vehicle = state.selectedVehicleId !== "all"
        ? getVehicleById(state.selectedVehicleId)
        : (state.vehicles[0] || null);
      updateSidebarVehicleChip();
      await refreshCurrentView();
    });

    // Global date filter
    $("#periodPreset").addEventListener("change", async (e) => {
      const val = e.target.value;
      state.range.preset = val;
      $("#customDateInputs").classList.toggle("show", val === "custom");
      if (val !== "custom") {
        const d = computePresetDates(val);
        state.range.start = d.start;
        state.range.end = d.end;
        await refreshCurrentView();
      }
    });
    $("#filterStart").addEventListener("change", async () => {
      state.range.start = $("#filterStart").value;
      await refreshCurrentView();
    });
    $("#filterEnd").addEventListener("change", async () => {
      state.range.end = $("#filterEnd").value;
      await refreshCurrentView();
    });

    // Quick add buttons
    $("#quickBookingBtn").addEventListener("click", () => openBookingModal());
    $("#quickFuelBtn").addEventListener("click", () => openFuelModal());
    $("#quickExpenseBtn").addEventListener("click", () => openExpenseModal());
    $("#quickKmBtn").addEventListener("click", () => openKmModal());

    $("#addBookingBtn").addEventListener("click", () => openBookingModal());
    $("#addFuelBtn").addEventListener("click", () => openFuelModal());
    $("#addExpenseBtn").addEventListener("click", () => openExpenseModal());
    $("#addKmBtn").addEventListener("click", () => openKmModal());
    $("#addVehicleBtn").addEventListener("click", () => openVehicleModal());
    $("#addLoanBtn").addEventListener("click", () => openLoanModal());
    $("#exportLoansBtn").addEventListener("click", () => downloadCsv("loans"));
    $("#repExpLoans").addEventListener("click", () => downloadCsv("loans"));

    // Loan modal live calculators & tabs
    ["#lPrincipal", "#lRate", "#lTenure", "#lInterestType"].forEach((sel) => {
      $(sel).addEventListener("input", updateLoanCalc);
      $(sel).addEventListener("change", updateLoanCalc);
    });
    $("#ppAmount").addEventListener("input", updatePartPayPreview);
    $("#ppStrategy").addEventListener("change", updatePartPayPreview);
    $("#rmNewRate").addEventListener("input", updateRatePreview);
    $$("[data-loan-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.loanTab;
        $$("[data-loan-tab]").forEach((b) => b.classList.toggle("active", b === btn));
        $("#loanTabPending").style.display = tab === "pending" ? "block" : "none";
        $("#loanTabHistory").style.display = tab === "history" ? "block" : "none";
      });
    });

    $("#loanForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const id = data.id;
      delete data.id;
      try {
        if (id) {
          await api(`/api/loans/${id}`, { method: "PUT", body: JSON.stringify(data) });
          toast("Loan updated!", "success");
        } else {
          await api("/api/loans", { method: "POST", body: JSON.stringify(data) });
          toast("Vehicle loan added!", "success");
        }
        closeModal("loanModal");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    $("#payEmiForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const lid = data.loan_id;
      delete data.loan_id;
      data.log_expense = e.target.elements.log_expense.checked ? 1 : 0;
      try {
        const res = await api(`/api/loans/${lid}/pay-emi`, { method: "POST", body: JSON.stringify(data) });
        closeModal("payEmiModal");
        toast(
          res.loan.status === "Closed"
            ? "Final EMI recorded — Loan is now Closed!"
            : `EMI recorded! ${res.loan.remaining_tenure_months} pending EMI(s) left.`,
          "success"
        );
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    $("#partPayForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const lid = data.loan_id;
      delete data.loan_id;
      data.log_expense = e.target.elements.log_expense.checked ? 1 : 0;
      try {
        const res = await api(`/api/loans/${lid}/part-payment`, { method: "POST", body: JSON.stringify(data) });
        closeModal("partPayModal");
        const p = res.preview || {};
        toast(
          p.closes_loan
            ? "Loan fully foreclosed & closed!"
            : p.strategy === "reduce_emi"
              ? `Part-payment applied! EMI reduced to ${fmtINR(p.new_emi)}/mo (saves ${fmtINR(p.monthly_emi_saved)}/mo).`
              : `Part-payment applied! Pending EMIs reduced to ${p.new_remaining_months} months.`,
          "success"
        );
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    $("#rateForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const lid = data.loan_id;
      delete data.loan_id;
      try {
        const res = await api(`/api/loans/${lid}/update-rate`, { method: "POST", body: JSON.stringify(data) });
        closeModal("rateModal");
        toast(`Rate updated to ${res.loan.interest_rate}%. Revised EMI: ${fmtINR(res.loan.current_emi)}/mo.`, "success");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    // Sync odometer hints when changing vehicle inside modals
    $("#bVehicleSelect").addEventListener("change", (e) => {
      const f = $("#bookingForm");
      if (f.elements.id.value) return;
      const veh = getVehicleById(e.target.value);
      f.elements.start_km.placeholder = veh && veh.current_odometer ? `Current: ${veh.current_odometer}` : "Optional";
    });
    $("#fVehicleSelect").addEventListener("change", (e) => {
      const f = $("#fuelForm");
      if (f.elements.id.value) return;
      const veh = getVehicleById(e.target.value);
      f.elements.odometer.placeholder = veh && veh.current_odometer ? `Latest: ${veh.current_odometer} km` : "e.g. 15800";
    });
    $("#kVehicleSelect").addEventListener("change", (e) => {
      const f = $("#kmForm");
      if (f.elements.id.value) return;
      const veh = getVehicleById(e.target.value);
      if (veh && veh.current_odometer) f.elements.start_km.value = veh.current_odometer;
    });

    // Live calculators
    ["#bStartKm","#bEndKm","#bTotalKm","#bRateType","#bRateValue","#bBaseFare","#bExtra","#bDiscount","#bAdvance"]
      .forEach((sel) => $(sel).addEventListener("input", updateBookingCalc));

    $("#fLiters").addEventListener("input", () => {
      const l = parseFloat($("#fLiters").value) || 0;
      const r = parseFloat($("#fRate").value) || 0;
      if (l > 0 && r > 0) $("#fTotal").value = (l * r).toFixed(2);
    });
    $("#fRate").addEventListener("input", () => {
      const l = parseFloat($("#fLiters").value) || 0;
      const r = parseFloat($("#fRate").value) || 0;
      if (l > 0 && r > 0) $("#fTotal").value = (l * r).toFixed(2);
    });
    $("#fTotal").addEventListener("input", () => {
      const l = parseFloat($("#fLiters").value) || 0;
      const t = parseFloat($("#fTotal").value) || 0;
      if (l > 0 && t > 0) $("#fRate").value = (t / l).toFixed(2);
    });

    const updateKmPreview = () => {
      const s = parseFloat($("#kStart").value);
      const e = parseFloat($("#kEnd").value);
      $("#kDistPreview").value = (!isNaN(s) && !isNaN(e) && e >= s) ? `${fmtNum(e - s, 1)} km` : "—";
    };
    $("#kStart").addEventListener("input", updateKmPreview);
    $("#kEnd").addEventListener("input", updateKmPreview);

    // Form submits
    $("#bookingForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const id = data.id;
      delete data.id;
      try {
        if (id) {
          await api(`/api/bookings/${id}`, { method: "PUT", body: JSON.stringify(data) });
          toast("Booking updated!", "success");
        } else {
          await api("/api/bookings", { method: "POST", body: JSON.stringify(data) });
          toast("Booking saved to database!", "success");
        }
        closeModal("bookingModal");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    $("#fuelForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const id = data.id;
      delete data.id;
      data.full_tank = e.target.elements.full_tank.checked ? 1 : 0;
      try {
        if (id) {
          await api(`/api/fuelings/${id}`, { method: "PUT", body: JSON.stringify(data) });
          toast("Fuel entry updated!", "success");
        } else {
          await api("/api/fuelings", { method: "POST", body: JSON.stringify(data) });
          toast("Fuel entry saved & mileage calculated!", "success");
        }
        closeModal("fuelModal");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    $("#expenseForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const id = data.id;
      delete data.id;
      try {
        if (id) {
          await api(`/api/expenses/${id}`, { method: "PUT", body: JSON.stringify(data) });
          toast("Expense updated!", "success");
        } else {
          await api("/api/expenses", { method: "POST", body: JSON.stringify(data) });
          toast("Expense saved!", "success");
        }
        closeModal("expenseModal");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    $("#kmForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const id = data.id;
      delete data.id;
      try {
        if (id) {
          await api(`/api/odometer-logs/${id}`, { method: "PUT", body: JSON.stringify(data) });
          toast("KM log updated!", "success");
        } else {
          await api("/api/odometer-logs", { method: "POST", body: JSON.stringify(data) });
          toast("KM log saved!", "success");
        }
        closeModal("kmModal");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    $("#vehicleModalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      const id = data.id;
      delete data.id;
      try {
        if (id) {
          await api(`/api/vehicles/${id}`, { method: "PUT", body: JSON.stringify(data) });
          toast("Vehicle updated!", "success");
        } else {
          const created = await api("/api/vehicles", { method: "POST", body: JSON.stringify(data) });
          toast(`Added vehicle: ${created.name}${created.reg_no ? " (" + created.reg_no + ")" : ""}!`, "success");
        }
        closeModal("vehicleModal");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });

    // Filters
    let searchTimer;
    $("#bookingSearch").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadBookings, 220);
    });
    $("#bookingStatusFilter").addEventListener("change", loadBookings);
    $("#bookingPayFilter").addEventListener("change", loadBookings);

    $("#expenseSearch").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadExpenses, 220);
    });
    $("#expenseCategoryFilter").addEventListener("change", loadExpenses);
    $("#kmSourceFilter").addEventListener("change", loadKmTimeline);

    // Exports
    $("#exportBookingsBtn").addEventListener("click", () => downloadCsv("bookings"));
    $("#exportFuelBtn").addEventListener("click", () => downloadCsv("fuelings"));
    $("#exportExpenseBtn").addEventListener("click", () => downloadCsv("expenses"));
    $("#exportKmBtn").addEventListener("click", () => downloadCsv("odometer"));
    $("#exportPnlBtn").addEventListener("click", () => downloadCsv("pnl"));
    $("#repExpBookings").addEventListener("click", () => downloadCsv("bookings"));
    $("#repExpFuel").addEventListener("click", () => downloadCsv("fuelings"));
    $("#repExpExpenses").addEventListener("click", () => downloadCsv("expenses"));
    $("#repExpKm").addEventListener("click", () => downloadCsv("odometer"));
    $("#repExpPnl").addEventListener("click", () => downloadCsv("pnl"));

    // Backup / Restore / Sample / Clear
    $("#backupBtn").addEventListener("click", () => {
      window.location.href = "/api/backup";
      toast("Downloading full SQLite JSON backup...", "info");
    });
    $("#restoreBtn").addEventListener("click", () => $("#restoreFileInput").click());
    $("#restoreFileInput").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      if (!confirm(`Restore database from "${file.name}"? This will replace existing data.`)) {
        e.target.value = "";
        return;
      }
      try {
        const text = await file.text();
        await api("/api/restore", { method: "POST", body: text });
        toast("Database restored successfully!", "success");
        await refreshAll();
      } catch (err) {
        toast("Restore failed: " + err.message, "error");
      } finally {
        e.target.value = "";
      }
    });
    $("#loadSampleBtn").addEventListener("click", async () => {
      if (!confirm("Load demo Force Traveller records? Current entries will be replaced.")) return;
      try {
        await api("/api/sample-data", { method: "POST", body: JSON.stringify({}) });
        toast("Sample data loaded!", "success");
        await refreshAll();
      } catch (err) { toast(err.message, "error"); }
    });
    $("#clearDataBtn").addEventListener("click", handleClearData);

    // Auth forms & controls
    $$("[data-pw-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.pwTarget);
        if (!input) return;
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        btn.textContent = showing ? "Show" : "Hide";
      });
    });

    $("#loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      showAuthError("");
      const btn = $("#loginSubmitBtn");
      btn.disabled = true;
      btn.textContent = "Signing in…";
      try {
        const res = await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({
            username: $("#loginUsername").value.trim(),
            password: $("#loginPassword").value,
            remember: $("#loginRemember").checked,
          }),
        });
        $("#loginPassword").value = "";
        hideAuthGate(res.user, 1);
        await refreshAll();
        toast(`Welcome back, ${res.user.display_name || res.user.username}!`, "success");
      } catch (err) {
        showAuthError(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = "Sign In";
      }
    });

    $("#setupForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      showAuthError("");
      const pw = $("#setupPassword").value;
      const confirmPw = $("#setupConfirmPassword").value;
      if (pw !== confirmPw) {
        showAuthError("Passwords do not match.");
        return;
      }
      const btn = $("#setupSubmitBtn");
      btn.disabled = true;
      btn.textContent = "Creating account…";
      try {
        const res = await api("/api/auth/setup", {
          method: "POST",
          body: JSON.stringify({
            display_name: $("#setupDisplayName").value.trim(),
            username: $("#setupUsername").value.trim(),
            password: pw,
            confirm_password: confirmPw,
          }),
        });
        $("#setupPassword").value = "";
        $("#setupConfirmPassword").value = "";
        hideAuthGate(res.user, 1);
        await refreshAll();
        toast("Admin account created! Your tracker is now secured.", "success");
      } catch (err) {
        showAuthError(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = "Create Admin Account & Enter";
      }
    });

    $("#sidebarLogoutBtn").addEventListener("click", handleLogout);
    $("#settingsLogoutBtn").addEventListener("click", handleLogout);

    $("#logoutAllBtn").addEventListener("click", async () => {
      if (!confirm("Sign out all other devices? Your current session will remain active.")) return;
      try {
        const res = await api("/api/auth/logout-all", { method: "POST", body: JSON.stringify({}) });
        state.activeSessions = res.active_sessions || 1;
        updateAccountUI();
        toast("Signed out all other devices.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    });

    $("#changePasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = formToObj(e.target);
      if (data.new_password !== data.confirm_password) {
        toast("New passwords do not match.", "error");
        return;
      }
      try {
        const res = await api("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify(data),
        });
        e.target.reset();
        state.activeSessions = 1;
        updateAccountUI();
        toast(res.message || "Password updated!", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    });

    // Re-render SVG charts cleanly on resize
    let resizeTimer;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.view === "dashboard" && state.dashboard) {
          Charts.renderPnlBarChart("pnlChart", state.dashboard.monthly_series);
          Charts.renderMileageChart("mileageChart", state.dashboard.mileage_series);
        }
      }, 150);
    });
  }

  /* ---------- Init ---------- */
  async function init() {
    const initial = computePresetDates("last_90");
    state.range.start = initial.start;
    state.range.end = initial.end;
    bindEvents();
    await checkAuthAndBoot();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
