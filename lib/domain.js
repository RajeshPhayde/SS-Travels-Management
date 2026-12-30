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

function todayIso() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

function shiftDateIso(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

function toFloat(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toOptFloat(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toInt(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function toOptInt(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : null;
}

function toStr(value, fallback = "") {
  if (value === null || value === undefined) return fallback;
  return String(value).trim();
}

function validateDate(value, fallback = "") {
  const s = toStr(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fallback;
}

function round(num, decimals = 2) {
  const p = 10 ** decimals;
  return Math.round((Number(num) + Number.EPSILON) * p) / p;
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function parseVehicleId(value) {
  const s = toStr(value).toLowerCase();
  if (!s || s === "all") return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) {
    throw httpError("Invalid vehicle ID.", 400);
  }
  return n;
}

function vehicleLabel(v) {
  return toStr(v.reg_no) || toStr(v.name) || `Vehicle #${v.id}`;
}

function inDateRange(d, start, end) {
  if (start && d < start) return false;
  if (end && d > end) return false;
  return true;
}

function fmtINRPlain(v) {
  return Math.round(toFloat(v)).toLocaleString("en-IN");
}

function daysBetween(isoDate, fromIso = todayIso()) {
  const a = new Date(`${isoDate}T00:00:00Z`).getTime();
  const b = new Date(`${fromIso}T00:00:00Z`).getTime();
  return Math.round((a - b) / 86400000);
}

function monthLabel(ym) {
  const parts = ym.split("-");
  if (parts.length !== 2) return ym;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = Number(parts[1]);
  const yy = parts[0].slice(2);
  return months[m - 1] ? `${months[m - 1]} ${yy}` : ym;
}

function computeFuelingMetrics(rows) {
  const byVehicle = new Map();
  for (const row of rows) {
    const vid = toInt(row.vehicle_id, 1);
    if (!byVehicle.has(vid)) byVehicle.set(vid, []);
    byVehicle.get(vid).push({ ...row });
  }

  const enriched = [];
  for (const vrows of byVehicle.values()) {
    const asc = vrows.sort((a, b) => {
      const oDiff = toFloat(a.odometer) - toFloat(b.odometer);
      if (oDiff !== 0) return oDiff;
      const dDiff = String(a.date || "").localeCompare(String(b.date || ""));
      if (dDiff !== 0) return dDiff;
      return toInt(a.id) - toInt(b.id);
    });

    let lastFullIdx = null;
    let litersSinceFull = 0;
    let costSinceFull = 0;

    for (let i = 0; i < asc.length; i++) {
      const row = asc[i];
      row.distance_since_prev = null;
      row.mileage_kmpl = null;
      row.fuel_cost_per_km = null;
      row.cycle_km = null;
      row.cycle_liters = null;

      if (i > 0) {
        const distPrev = toFloat(row.odometer) - toFloat(asc[i - 1].odometer);
        if (distPrev > 0) row.distance_since_prev = round(distPrev, 1);
      }

      const isFull = Number(row.full_tank) === 1;
      if (lastFullIdx === null) {
        if (isFull) {
          lastFullIdx = i;
          litersSinceFull = 0;
          costSinceFull = 0;
        }
      } else {
        litersSinceFull += toFloat(row.liters);
        costSinceFull += toFloat(row.total_cost);
        if (isFull) {
          const cycleDist = toFloat(row.odometer) - toFloat(asc[lastFullIdx].odometer);
          if (cycleDist > 0 && litersSinceFull > 0) {
            row.cycle_km = round(cycleDist, 1);
            row.cycle_liters = round(litersSinceFull, 2);
            row.mileage_kmpl = round(cycleDist / litersSinceFull, 2);
            row.fuel_cost_per_km = round(costSinceFull / cycleDist, 2);
          }
          lastFullIdx = i;
          litersSinceFull = 0;
          costSinceFull = 0;
        }
      }
      enriched.push(row);
    }
  }

  return enriched.sort((a, b) => {
    const dDiff = String(b.date || "").localeCompare(String(a.date || ""));
    if (dDiff !== 0) return dDiff;
    const oDiff = toFloat(b.odometer) - toFloat(a.odometer);
    if (oDiff !== 0) return oDiff;
    return toInt(b.id) - toInt(a.id);
  });
}

function getVehicleOdometerFromData(vehicle, bookings, fuelings, expenses, odoLogs) {
  const vid = Number(vehicle.id);
  const cands = [toFloat(vehicle.opening_odometer, 0)];
  for (const b of bookings) {
    if (Number(b.vehicle_id) !== vid) continue;
    if (b.end_km != null && b.end_km !== "") cands.push(toFloat(b.end_km));
    if (b.start_km != null && b.start_km !== "") cands.push(toFloat(b.start_km));
  }
  for (const f of fuelings) {
    if (Number(f.vehicle_id) === vid) cands.push(toFloat(f.odometer));
  }
  for (const e of expenses) {
    if (Number(e.vehicle_id) === vid && e.odometer != null && e.odometer !== "") cands.push(toFloat(e.odometer));
  }
  for (const o of odoLogs) {
    if (Number(o.vehicle_id) === vid) cands.push(toFloat(o.end_km));
  }
  return round(Math.max(...cands), 1);
}

async function loadAllBusinessData(store) {
  const [vehicles, bookings, fuelings, expenses, odoLogs, loans, loanPayments] = await Promise.all([
    store.getAll("vehicles"),
    store.getAll("bookings"),
    store.getAll("fuelings"),
    store.getAll("expenses"),
    store.getAll("odometer_logs"),
    store.getAll("loans"),
    store.getAll("loan_payments"),
  ]);
  vehicles.sort((a, b) => Number(a.id) - Number(b.id));
  loans.sort((a, b) => Number(a.id) - Number(b.id));
  return { vehicles, bookings, fuelings, expenses, odoLogs, loans, loanPayments };
}

function enrichFleet(vehicles, bookings, fuelings, expenses, odoLogs, loans = []) {
  return vehicles.map((v) => {
    const vid = Number(v.id);
    const curOdo = getVehicleOdometerFromData(v, bookings, fuelings, expenses, odoLogs);
    const opening = toFloat(v.opening_odometer, 0);
    const interval = Math.max(1000, toFloat(v.service_interval_km, 10000));
    const lastSrv = toFloat(v.last_service_km, 0);
    const nextSrv = round(lastSrv + interval, 1);
    const bookingCount = bookings.filter((b) => Number(b.vehicle_id) === vid).length;
    const fuelCount = fuelings.filter((f) => Number(f.vehicle_id) === vid).length;
    const expenseCount = expenses.filter((e) => Number(e.vehicle_id) === vid).length;
    const odoCount = odoLogs.filter((o) => Number(o.vehicle_id) === vid).length;
    const vLoans = loans.filter((l) => Number(l.vehicle_id) === vid);
    const activeVLoans = vLoans.filter((l) => (l.status || "Active") === "Active");
    return {
      ...v,
      status: v.status || "Active",
      current_odometer: curOdo,
      total_run_since_opening: round(Math.max(0, curOdo - opening), 1),
      next_service_km: nextSrv,
      km_to_service: round(nextSrv - curOdo, 1),
      booking_count: bookingCount,
      fuel_count: fuelCount,
      expense_count: expenseCount,
      odo_count: odoCount,
      loan_count: vLoans.length,
      active_loan_emi: round(activeVLoans.reduce((s, l) => s + toFloat(l.current_emi), 0), 2),
      active_loan_pending_emis: activeVLoans.reduce((s, l) => s + toInt(l.remaining_tenure_months), 0),
      active_loan_outstanding: round(activeVLoans.reduce((s, l) => s + toFloat(l.outstanding_principal), 0), 2),
      record_count: bookingCount + fuelCount + expenseCount + odoCount + vLoans.length,
    };
  });
}

async function getFleetVehicles(store) {
  const { vehicles, bookings, fuelings, expenses, odoLogs, loans } = await loadAllBusinessData(store);
  return enrichFleet(vehicles, bookings, fuelings, expenses, odoLogs, loans);
}

async function getDefaultVehicleId(store) {
  const vehicles = (await store.getAll("vehicles")).sort((a, b) => Number(a.id) - Number(b.id));
  const active = vehicles.find((v) => (v.status || "Active") === "Active");
  const picked = active || vehicles[0];
  if (!picked) throw httpError("No vehicles found. Please add a vehicle first.", 400);
  return Number(picked.id);
}

async function resolveBodyVehicleId(store, raw) {
  const vid = parseVehicleId(raw);
  if (vid === null) return getDefaultVehicleId(store);
  const found = await store.getById("vehicles", vid);
  if (!found) throw httpError("Selected vehicle does not exist.", 400);
  return vid;
}

function parseVehiclePayload(body) {
  const name = toStr(body.name);
  if (!name) throw httpError("Vehicle name is required.", 400);
  let status = toStr(body.status, "Active");
  if (!["Active", "Inactive", "Maintenance"].includes(status)) status = "Active";
  return {
    name,
    model: toStr(body.model),
    reg_no: toStr(body.reg_no).toUpperCase(),
    seating_capacity: Math.max(1, toInt(body.seating_capacity, 17)),
    fuel_type: toStr(body.fuel_type, "Diesel"),
    opening_odometer: Math.max(0, toFloat(body.opening_odometer, 0)),
    tank_capacity: Math.max(1, toFloat(body.tank_capacity, 70)),
    service_interval_km: Math.max(1000, toFloat(body.service_interval_km, 10000)),
    last_service_km: Math.max(0, toFloat(body.last_service_km, 0)),
    insurance_expiry: validateDate(body.insurance_expiry),
    fitness_expiry: validateDate(body.fitness_expiry),
    permit_expiry: validateDate(body.permit_expiry),
    puc_expiry: validateDate(body.puc_expiry),
    tax_expiry: validateDate(body.tax_expiry),
    status,
    notes: toStr(body.notes),
  };
}

function generateBookingCode(bookings) {
  let maxId = 0;
  for (const b of bookings) {
    if (Number(b.id) > maxId) maxId = Number(b.id);
  }
  return `TRV-${String(maxId + 1).padStart(3, "0")}`;
}

function parseBookingPayload(body, existingCode = null, allBookings = []) {
  const cust = toStr(body.customer_name);
  if (!cust) throw httpError("Customer name is required.", 400);
  const tripStart = validateDate(body.trip_start_date, todayIso());
  const bookingDate = validateDate(body.booking_date, tripStart);
  const tripEnd = validateDate(body.trip_end_date, "");

  const startKm = toOptFloat(body.start_km);
  const endKm = toOptFloat(body.end_km);
  if (startKm !== null && endKm !== null && endKm < startKm) {
    throw httpError("End KM cannot be less than Start KM.", 400);
  }
  const totalKm =
    startKm !== null && endKm !== null
      ? round(endKm - startKm, 1)
      : Math.max(0, toFloat(body.total_km, 0));

  const rateType = toStr(body.rate_type, "Fixed");
  const rateValue = Math.max(0, toFloat(body.rate_value, 0));
  let baseFare = Math.max(0, toFloat(body.base_fare, 0));
  if (baseFare === 0 && rateType === "Per KM" && rateValue > 0 && totalKm > 0) {
    baseFare = round(rateValue * totalKm, 2);
  }

  const extraCharges = Math.max(0, toFloat(body.extra_charges, 0));
  const discount = Math.max(0, toFloat(body.discount, 0));
  const totalAmount = round(Math.max(0, baseFare + extraCharges - discount), 2);
  const advancePaid = Math.max(0, toFloat(body.advance_paid, 0));
  let balanceAmount = round(Math.max(0, totalAmount - advancePaid), 2);

  const status = toStr(body.status, "Upcoming");
  let paymentStatus;
  if (status === "Cancelled") {
    paymentStatus = "Cancelled";
    balanceAmount = 0;
  } else if (totalAmount > 0 && balanceAmount <= 0.01) {
    paymentStatus = "Paid";
  } else if (advancePaid > 0) {
    paymentStatus = "Partial";
  } else {
    paymentStatus = "Pending";
  }

  const code = toStr(body.booking_code) || existingCode || generateBookingCode(allBookings);

  return {
    booking_code: code,
    booking_date: bookingDate,
    trip_start_date: tripStart,
    trip_end_date: tripEnd,
    customer_name: cust,
    customer_phone: toStr(body.customer_phone),
    pickup_location: toStr(body.pickup_location),
    drop_location: toStr(body.drop_location),
    trip_type: toStr(body.trip_type, "Outstation"),
    passengers: Math.max(1, toInt(body.passengers, 1)),
    driver_name: toStr(body.driver_name),
    rate_type: rateType,
    rate_value: rateValue,
    start_km: startKm,
    end_km: endKm,
    total_km: totalKm,
    base_fare: round(baseFare, 2),
    extra_charges: round(extraCharges, 2),
    discount: round(discount, 2),
    total_amount: totalAmount,
    advance_paid: round(advancePaid, 2),
    balance_amount: balanceAmount,
    payment_mode: toStr(body.payment_mode, "UPI"),
    payment_status: paymentStatus,
    status,
    notes: toStr(body.notes),
  };
}

function buildKmTimelineFromData(data, start = null, end = null, vehicleId = null) {
  const { vehicles, bookings, fuelings, expenses, odoLogs } = data;
  const fleet = enrichFleet(vehicles, bookings, fuelings, expenses, odoLogs);
  const vehMap = new Map(fleet.map((v) => [Number(v.id), v]));
  const targetVehicles = vehicleId !== null && vehMap.has(vehicleId) ? [vehMap.get(vehicleId)] : fleet;
  const matchVehicle = (row) => vehicleId === null || Number(row.vehicle_id) === vehicleId;

  const events = [];

  for (const r of bookings) {
    if (r.status === "Cancelled" || !matchVehicle(r) || !inDateRange(r.trip_start_date, start, end)) continue;
    const skm = toOptFloat(r.start_km);
    const ekm = toOptFloat(r.end_km);
    if (skm !== null || ekm !== null) {
      const dist = skm !== null && ekm !== null && ekm >= skm ? round(ekm - skm, 1) : toFloat(r.total_km);
      const veh = vehMap.get(Number(r.vehicle_id)) || {};
      events.push({
        uid: `booking-${r.id}`,
        vehicle_id: r.vehicle_id,
        vehicle_name: veh.name || "",
        vehicle_reg_no: veh.reg_no || "",
        source: "Booking",
        source_id: r.id,
        date: r.trip_start_date,
        start_km: skm,
        end_km: ekm,
        odometer: ekm !== null ? ekm : skm,
        distance_km: dist,
        label: r.pickup_location || r.drop_location
          ? `${r.customer_name} (${r.pickup_location || ""} → ${r.drop_location || ""})`
          : r.customer_name,
        driver_name: r.driver_name || "",
        purpose: r.trip_type || "",
        notes: r.booking_code || "",
      });
    }
  }

  const enrichedFuel = computeFuelingMetrics(fuelings.filter(matchVehicle));
  for (const r of enrichedFuel) {
    if (!inDateRange(r.date, start, end)) continue;
    const veh = vehMap.get(Number(r.vehicle_id)) || {};
    events.push({
      uid: `fuel-${r.id}`,
      vehicle_id: r.vehicle_id,
      vehicle_name: veh.name || "",
      vehicle_reg_no: veh.reg_no || "",
      source: "Fueling",
      source_id: r.id,
      date: r.date,
      start_km: null,
      end_km: r.odometer,
      odometer: r.odometer,
      distance_km: r.distance_since_prev || 0,
      label: `Diesel ${r.liters} L @ ₹${r.rate_per_liter}` + (r.mileage_kmpl ? ` · ${r.mileage_kmpl} km/L` : ""),
      driver_name: r.filled_by || "",
      purpose: Number(r.full_tank) === 1 ? "Full Tank" : "Partial Fill",
      notes: r.station || "",
    });
  }

  for (const r of odoLogs) {
    if (!matchVehicle(r) || !inDateRange(r.date, start, end)) continue;
    const veh = vehMap.get(Number(r.vehicle_id)) || {};
    events.push({
      uid: `odo-${r.id}`,
      vehicle_id: r.vehicle_id,
      vehicle_name: veh.name || "",
      vehicle_reg_no: veh.reg_no || "",
      source: "KM Log",
      source_id: r.id,
      date: r.date,
      start_km: r.start_km,
      end_km: r.end_km,
      odometer: r.end_km,
      distance_km: r.distance_km,
      label: r.notes || r.purpose,
      driver_name: r.driver_name || "",
      purpose: r.purpose || "",
      notes: "",
    });
  }

  events.sort((a, b) => {
    const dDiff = String(b.date || "").localeCompare(String(a.date || ""));
    if (dDiff !== 0) return dDiff;
    return toFloat(b.odometer) - toFloat(a.odometer);
  });

  const tripKm = round(events.filter((e) => e.source === "Booking").reduce((s, e) => s + toFloat(e.distance_km), 0), 1);
  const deadKm = round(events.filter((e) => e.source === "KM Log").reduce((s, e) => s + toFloat(e.distance_km), 0), 1);
  const totalRunSpan = round(targetVehicles.reduce((s, v) => s + toFloat(v.total_run_since_opening), 0), 1);

  let periodKm = 0;
  for (const v of targetVehicles) {
    const vid = Number(v.id);
    const vevents = events.filter((e) => Number(e.vehicle_id) === vid);
    const pts = [];
    for (const e of vevents) {
      if (e.odometer != null) pts.push(toFloat(e.odometer));
      if (e.start_km != null) pts.push(toFloat(e.start_km));
    }
    const vTrip = vevents.filter((e) => e.source === "Booking").reduce((s, e) => s + toFloat(e.distance_km), 0);
    const vDead = vevents.filter((e) => e.source === "KM Log").reduce((s, e) => s + toFloat(e.distance_km), 0);
    const span = pts.length >= 2 ? Math.max(...pts) - Math.min(...pts) : vTrip + vDead;
    periodKm += Math.max(span, vTrip + vDead);
  }
  periodKm = round(periodKm, 1);

  const isFleet = vehicleId === null && fleet.length > 1;
  let primaryV = {
    opening_odometer: 0,
    current_odometer: 0,
    next_service_km: 10000,
    last_service_km: 0,
    service_interval_km: 10000,
    km_to_service: 10000,
  };
  if (vehicleId !== null && vehMap.has(vehicleId)) {
    primaryV = vehMap.get(vehicleId);
  } else if (targetVehicles.length) {
    primaryV = [...targetVehicles].sort((a, b) => toFloat(a.km_to_service) - toFloat(b.km_to_service))[0];
  }

  const vehicleServices = targetVehicles.map((v) => ({
    id: v.id,
    name: v.name,
    reg_no: v.reg_no,
    status: v.status || "Active",
    current_odometer: v.current_odometer,
    last_service_km: toFloat(v.last_service_km),
    service_interval_km: Math.max(1000, toFloat(v.service_interval_km, 10000)),
    next_service_km: v.next_service_km,
    km_to_service: v.km_to_service,
  }));

  return {
    events,
    summary: {
      is_fleet: isFleet,
      vehicle_count: targetVehicles.length,
      active_vehicle_count: targetVehicles.filter((v) => (v.status || "Active") === "Active").length,
      opening_odometer: isFleet
        ? round(targetVehicles.reduce((s, v) => s + toFloat(v.opening_odometer), 0), 1)
        : toFloat(primaryV.opening_odometer),
      current_odometer: toFloat(primaryV.current_odometer),
      total_run_since_opening: totalRunSpan,
      period_km: periodKm,
      trip_km: tripKm,
      other_logged_km: deadKm,
      next_service_km: toFloat(primaryV.next_service_km),
      last_service_km: toFloat(primaryV.last_service_km),
      service_interval_km: Math.max(1000, toFloat(primaryV.service_interval_km, 10000)),
      km_to_service: toFloat(primaryV.km_to_service),
      dead_km_pct: tripKm + deadKm > 0 ? round((deadKm / (tripKm + deadKm)) * 100, 1) : 0,
      vehicle_services: vehicleServices,
    },
  };
}

async function buildDashboard(store, start = null, end = null, vehicleId = null) {
  const loanMath = require("./loans");
  const data = await loadAllBusinessData(store);
  const { vehicles, bookings: rawBookings, fuelings: rawFuelings, expenses: rawExpenses, odoLogs, loans: rawLoans, loanPayments: rawLoanPayments } = data;
  const fleet = enrichFleet(vehicles, rawBookings, rawFuelings, rawExpenses, odoLogs, rawLoans);
  const vehMap = new Map(fleet.map((v) => [Number(v.id), v]));

  let effectiveVid = vehicleId;
  let selectedVeh = null;
  let targetVehicles = fleet;
  if (effectiveVid !== null && vehMap.has(effectiveVid)) {
    selectedVeh = vehMap.get(effectiveVid);
    targetVehicles = [selectedVeh];
  } else {
    effectiveVid = null;
    selectedVeh = fleet[0] || null;
  }

  const isSample = (await store.getMeta("is_sample_data")) === "1";
  const matchVehicle = (row) => effectiveVid === null || Number(row.vehicle_id) === effectiveVid;

  const bookings = rawBookings
    .filter((b) => matchVehicle(b) && inDateRange(b.trip_start_date, start, end))
    .map((b) => {
      const v = vehMap.get(Number(b.vehicle_id)) || {};
      return { ...b, vehicle_name: v.name || "", vehicle_reg_no: v.reg_no || "" };
    })
    .sort((a, b) => String(b.trip_start_date || "").localeCompare(String(a.trip_start_date || "")) || Number(b.id) - Number(a.id));

  const activeBookings = bookings.filter((b) => b.status !== "Cancelled");

  const allFuelings = computeFuelingMetrics(
    rawFuelings.filter(matchVehicle).map((f) => {
      const v = vehMap.get(Number(f.vehicle_id)) || {};
      return { ...f, vehicle_name: v.name || "", vehicle_reg_no: v.reg_no || "" };
    })
  );
  const fuelings = allFuelings.filter((f) => inDateRange(f.date, start, end));

  const expenses = rawExpenses
    .filter((e) => matchVehicle(e) && inDateRange(e.date, start, end))
    .map((e) => {
      const v = vehMap.get(Number(e.vehicle_id)) || {};
      return { ...e, vehicle_name: v.name || "", vehicle_reg_no: v.reg_no || "" };
    })
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.id) - Number(a.id));

  const revenueBilled = round(activeBookings.reduce((s, b) => s + toFloat(b.total_amount), 0), 2);
  const revenueCollected = round(activeBookings.reduce((s, b) => s + toFloat(b.advance_paid), 0), 2);
  const pendingCollections = round(activeBookings.reduce((s, b) => s + toFloat(b.balance_amount), 0), 2);
  const fuelCost = round(fuelings.reduce((s, f) => s + toFloat(f.total_cost), 0), 2);
  const fuelLiters = round(fuelings.reduce((s, f) => s + toFloat(f.liters), 0), 2);
  const avgDieselRate = fuelLiters > 0 ? round(fuelCost / fuelLiters, 2) : 0;
  const otherExpense = round(expenses.reduce((s, e) => s + toFloat(e.amount), 0), 2);
  const totalExpense = round(fuelCost + otherExpense, 2);
  const netProfit = round(revenueBilled - totalExpense, 2);
  const cashProfit = round(revenueCollected - totalExpense, 2);
  const profitMargin = revenueBilled > 0 ? round((netProfit / revenueBilled) * 100, 1) : 0;

  const cycleRows = fuelings.filter((f) => f.cycle_km && f.cycle_liters);
  const totalCycleKm = cycleRows.reduce((s, f) => s + toFloat(f.cycle_km), 0);
  const totalCycleLiters = cycleRows.reduce((s, f) => s + toFloat(f.cycle_liters), 0);
  const avgMileage = totalCycleLiters > 0 ? round(totalCycleKm / totalCycleLiters, 2) : 0;

  const kmInfo = buildKmTimelineFromData(data, start, end, effectiveVid).summary;
  const tripKm = kmInfo.trip_km;
  let totalKmRun = start || end ? kmInfo.period_km : kmInfo.total_run_since_opening;
  if (totalKmRun <= 0) totalKmRun = tripKm;
  const costPerKm = totalKmRun > 0 ? round(totalExpense / totalKmRun, 2) : 0;
  const fuelPerKm = totalCycleKm > 0 ? round(fuelCost / totalCycleKm, 2) : totalKmRun > 0 ? round(fuelCost / totalKmRun, 2) : 0;
  const revPerKm = tripKm > 0 ? round(revenueBilled / tripKm, 2) : 0;
  const profitPerKm = totalKmRun > 0 ? round(netProfit / totalKmRun, 2) : 0;

  const monthlyMap = new Map();
  const ensureMonth = (ym) => {
    if (!monthlyMap.has(ym)) {
      monthlyMap.set(ym, { month: ym, revenue: 0, fuel: 0, other_expense: 0, profit: 0, km: 0 });
    }
    return monthlyMap.get(ym);
  };
  for (const b of activeBookings) {
    if (String(b.trip_start_date || "").length >= 7) {
      const m = ensureMonth(b.trip_start_date.slice(0, 7));
      m.revenue = round(m.revenue + toFloat(b.total_amount), 2);
      m.km = round(m.km + toFloat(b.total_km), 1);
    }
  }
  for (const f of fuelings) {
    if (String(f.date || "").length >= 7) {
      const m = ensureMonth(f.date.slice(0, 7));
      m.fuel = round(m.fuel + toFloat(f.total_cost), 2);
    }
  }
  for (const e of expenses) {
    if (String(e.date || "").length >= 7) {
      const m = ensureMonth(e.date.slice(0, 7));
      m.other_expense = round(m.other_expense + toFloat(e.amount), 2);
    }
  }
  const monthlySeries = Array.from(monthlyMap.keys())
    .sort()
    .map((ym) => {
      const item = monthlyMap.get(ym);
      const totExp = round(item.fuel + item.other_expense, 2);
      return {
        ...item,
        total_expense: totExp,
        profit: round(item.revenue - totExp, 2),
        label: monthLabel(ym),
      };
    });

  const catTotals = new Map();
  if (fuelCost > 0) catTotals.set("Diesel / Fuel", fuelCost);
  for (const e of expenses) {
    const c = e.category || "Other";
    catTotals.set(c, round((catTotals.get(c) || 0) + toFloat(e.amount), 2));
  }
  const expenseBreakdown = Array.from(catTotals.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([category, amount]) => ({
      category,
      amount: round(amount, 2),
      pct: totalExpense > 0 ? round((amount / totalExpense) * 100, 1) : 0,
    }));

  const mileageSeries = [...cycleRows]
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || toFloat(a.odometer) - toFloat(b.odometer))
    .map((f) => ({
      date: f.date,
      odometer: f.odometer,
      mileage_kmpl: f.mileage_kmpl,
      fuel_cost_per_km: f.fuel_cost_per_km,
      station: f.station || "",
      cycle_km: f.cycle_km,
      cycle_liters: f.cycle_liters,
      vehicle_reg_no: f.vehicle_reg_no || f.vehicle_name || "",
    }));

  const vehicleBreakdown = fleet.map((v) => {
    const vid = Number(v.id);
    const vb = activeBookings.filter((b) => Number(b.vehicle_id) === vid);
    const vf = fuelings.filter((f) => Number(f.vehicle_id) === vid);
    const ve = expenses.filter((e) => Number(e.vehicle_id) === vid);
    const vRev = round(vb.reduce((s, b) => s + toFloat(b.total_amount), 0), 2);
    const vFuel = round(vf.reduce((s, f) => s + toFloat(f.total_cost), 0), 2);
    const vOther = round(ve.reduce((s, e) => s + toFloat(e.amount), 0), 2);
    const vExp = round(vFuel + vOther, 2);
    const vCyc = vf.filter((f) => f.cycle_km && f.cycle_liters);
    const vCkm = vCyc.reduce((s, f) => s + toFloat(f.cycle_km), 0);
    const vCl = vCyc.reduce((s, f) => s + toFloat(f.cycle_liters), 0);
    return {
      id: vid,
      name: v.name,
      model: v.model,
      reg_no: v.reg_no,
      status: v.status || "Active",
      current_odometer: v.current_odometer,
      km_to_service: v.km_to_service,
      trips: vb.length,
      trip_km: round(vb.reduce((s, b) => s + toFloat(b.total_km), 0), 1),
      revenue: vRev,
      fuel_cost: vFuel,
      other_expense: vOther,
      total_expense: vExp,
      net_profit: round(vRev - vExp, 2),
      avg_mileage: vCl > 0 ? round(vCkm / vCl, 2) : 0,
    };
  });

  // Alerts
  const today = todayIso();
  const alerts = [];
  const multi = fleet.length > 1 && effectiveVid === null;
  for (const v of targetVehicles) {
    if ((v.status || "Active") === "Inactive") continue;
    const prefix = multi ? `${vehicleLabel(v)} · ` : "";
    if (toFloat(v.km_to_service) <= 1000) {
      const sev = v.km_to_service <= 0 ? "danger" : "warning";
      const msg = v.km_to_service <= 0
        ? `Service overdue by ${fmtINRPlain(Math.abs(v.km_to_service))} km`
        : `Next service due in ${fmtINRPlain(v.km_to_service)} km (at ${fmtINRPlain(v.next_service_km)} km)`;
      alerts.push({ type: "service", severity: sev, title: `${prefix}Vehicle Service`, message: msg, target: "odometer", vehicle_id: v.id });
    }
    for (const [field, label] of [
      ["insurance_expiry", "Insurance"],
      ["permit_expiry", "Permit"],
      ["fitness_expiry", "Fitness Certificate"],
      ["puc_expiry", "PUC"],
      ["tax_expiry", "Road Tax"],
    ]) {
      const val = String(v[field] || "");
      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
        const daysLeft = daysBetween(val, today);
        if (daysLeft <= 45) {
          const sev = daysLeft <= 7 ? "danger" : "warning";
          const msg = daysLeft < 0
            ? `${label} expired ${Math.abs(daysLeft)} days ago (${val})`
            : daysLeft === 0
              ? `${label} expires today (${val})`
              : `${label} expires in ${daysLeft} days (${val})`;
          alerts.push({ type: "document", severity: sev, title: `${prefix}${label} Expiry`, message: msg, target: "settings", vehicle_id: v.id });
        }
      }
    }
  }

  const unpaidAll = rawBookings
    .filter((b) => matchVehicle(b) && b.status !== "Cancelled" && toFloat(b.balance_amount) > 0.01)
    .map((b) => {
      const v = vehMap.get(Number(b.vehicle_id)) || {};
      return {
        id: b.id,
        vehicle_id: b.vehicle_id,
        booking_code: b.booking_code,
        customer_name: b.customer_name,
        balance_amount: b.balance_amount,
        trip_start_date: b.trip_start_date,
        status: b.status,
        vehicle_name: v.name || "",
        vehicle_reg_no: v.reg_no || "",
      };
    })
    .sort((a, b) => String(a.trip_start_date || "").localeCompare(String(b.trip_start_date || "")));

  const totalPendingAll = round(unpaidAll.reduce((s, r) => s + toFloat(r.balance_amount), 0), 2);
  if (unpaidAll.length > 0) {
    alerts.push({
      type: "payment",
      severity: "info",
      title: `${unpaidAll.length} Pending Payment(s)`,
      message: `₹${fmtINRPlain(totalPendingAll)} balance to collect across active/completed bookings`,
      target: "bookings",
    });
  }

  // Loan summary & upcoming/overdue EMI alerts
  const scopedLoans = rawLoans
    .filter((l) => matchVehicle(l))
    .map((l) => {
      const lp = rawLoanPayments.filter((p) => Number(p.loan_id) === Number(l.id));
      return loanMath.enrichLoan(l, vehMap.get(Number(l.vehicle_id)) || null, lp);
    });
  const loanSummary = loanMath.summarizeLoans(scopedLoans);
  for (const ln of scopedLoans) {
    if ((ln.status || "Active") !== "Active" || !ln.next_due_date) continue;
    if (ln.is_overdue || ln.is_due_soon) {
      const prefix = multi ? `${ln.vehicle_reg_no || ln.vehicle_name} · ` : "";
      const sev = ln.is_overdue ? "danger" : "warning";
      const msg = ln.is_overdue
        ? `EMI of ₹${fmtINRPlain(ln.current_emi)} overdue by ${Math.abs(ln.days_to_due)} days (${ln.next_due_date}) · ${ln.remaining_tenure_months} pending`
        : ln.days_to_due === 0
          ? `EMI of ₹${fmtINRPlain(ln.current_emi)} due today (${ln.next_due_date}) · ${ln.remaining_tenure_months} pending`
          : `EMI of ₹${fmtINRPlain(ln.current_emi)} due in ${ln.days_to_due} days (${ln.next_due_date}) · ${ln.remaining_tenure_months} pending`;
      alerts.push({
        type: "loan",
        severity: sev,
        title: `${prefix}${ln.lender_name} EMI`,
        message: msg,
        target: "loans",
        vehicle_id: ln.vehicle_id,
      });
    }
  }

  const upcomingAll = rawBookings
    .filter((b) => matchVehicle(b) && (b.status === "Upcoming" || b.status === "Ongoing"))
    .map((b) => {
      const v = vehMap.get(Number(b.vehicle_id)) || {};
      return {
        id: b.id,
        vehicle_id: b.vehicle_id,
        booking_code: b.booking_code,
        customer_name: b.customer_name,
        pickup_location: b.pickup_location,
        drop_location: b.drop_location,
        trip_start_date: b.trip_start_date,
        trip_end_date: b.trip_end_date,
        total_amount: b.total_amount,
        balance_amount: b.balance_amount,
        status: b.status,
        vehicle_name: v.name || "",
        vehicle_reg_no: v.reg_no || "",
      };
    })
    .sort((a, b) => String(a.trip_start_date || "").localeCompare(String(b.trip_start_date || "")))
    .slice(0, 5);

  const recent = [];
  for (const b of bookings.slice(0, 5)) {
    const vtag = multi ? `${b.vehicle_reg_no || b.vehicle_name} · ` : "";
    recent.push({
      kind: "booking",
      date: b.trip_start_date,
      title: `${b.customer_name} · ${b.drop_location || b.trip_type}`,
      subtitle: `${vtag}${b.booking_code} · ${b.status} (${b.payment_status})`,
      amount: b.total_amount,
      direction: "in",
      id: b.id,
      vehicle_id: b.vehicle_id,
    });
  }
  for (const f of fuelings.slice(0, 5)) {
    const vtag = multi ? `${f.vehicle_reg_no || f.vehicle_name} · ` : "";
    recent.push({
      kind: "fueling",
      date: f.date,
      title: `Diesel ${f.liters} L @ ₹${f.rate_per_liter}`,
      subtitle: `${vtag}Odo ${fmtINRPlain(f.odometer)} km` + (f.mileage_kmpl ? ` · ${f.mileage_kmpl} km/L` : ""),
      amount: f.total_cost,
      direction: "out",
      id: f.id,
      vehicle_id: f.vehicle_id,
    });
  }
  for (const e of expenses.slice(0, 5)) {
    const vtag = multi ? `${e.vehicle_reg_no || e.vehicle_name} · ` : "";
    recent.push({
      kind: "expense",
      date: e.date,
      title: e.category,
      subtitle: `${vtag}${e.vendor || e.notes || e.payment_mode}`,
      amount: e.amount,
      direction: "out",
      id: e.id,
      vehicle_id: e.vehicle_id,
    });
  }
  recent.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

  return {
    vehicle: selectedVeh,
    selected_vehicle_id: effectiveVid,
    vehicles: fleet,
    vehicle_breakdown: vehicleBreakdown,
    is_sample_data: isSample,
    range: { start: start || "", end: end || "" },
    kpis: {
      revenue_billed: revenueBilled,
      revenue_collected: revenueCollected,
      pending_collections: pendingCollections,
      total_pending_all: totalPendingAll,
      fuel_cost: fuelCost,
      fuel_liters: fuelLiters,
      avg_diesel_rate: avgDieselRate,
      other_expense: otherExpense,
      total_expense: totalExpense,
      net_profit: netProfit,
      cash_profit: cashProfit,
      profit_margin: profitMargin,
      trip_count: activeBookings.length,
      completed_trips: activeBookings.filter((b) => b.status === "Completed").length,
      upcoming_trips: activeBookings.filter((b) => b.status === "Upcoming" || b.status === "Ongoing").length,
      total_km_run: round(totalKmRun, 1),
      trip_km: round(tripKm, 1),
      avg_mileage: avgMileage,
      cost_per_km: costPerKm,
      fuel_per_km: fuelPerKm,
      rev_per_km: revPerKm,
      profit_per_km: profitPerKm,
    },
    km_summary: kmInfo,
    monthly_series: monthlySeries,
    expense_breakdown: expenseBreakdown,
    mileage_series: mileageSeries,
    alerts,
    upcoming_trips: upcomingAll,
    pending_bookings: unpaidAll.slice(0, 6),
    recent_activity: recent.slice(0, 8),
    loan_summary: loanSummary,
    expense_categories: EXPENSE_CATEGORIES,
  };
}

function makeCsv(headers, rows) {
  const escCell = (val) => {
    const s = val === null || val === undefined ? "" : String(val);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [headers.map(escCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escCell).join(","));
  }
  return Buffer.from("\uFEFF" + lines.join("\r\n"), "utf8");
}

async function seedSampleData(store) {
  const defaultVid = await getDefaultVehicleId(store);
  const d = (daysAgo) => shiftDateIso(-daysAgo);

  await Promise.all([
    store.clearCollection("expenses"),
    store.clearCollection("bookings"),
    store.clearCollection("fuelings"),
    store.clearCollection("odometer_logs"),
    store.clearCollection("loan_payments"),
    store.clearCollection("loans"),
  ]);

  await store.updateById("vehicles", defaultVid, {
    opening_odometer: 12000,
    last_service_km: 10000,
    service_interval_km: 10000,
    insurance_expiry: shiftDateIso(118),
    fitness_expiry: shiftDateIso(210),
    permit_expiry: shiftDateIso(18),
    puc_expiry: shiftDateIso(42),
    tax_expiry: shiftDateIso(88),
  });

  const sampleBookings = [
    ["TRV-001", d(78), d(76), d(75), "Ramesh Kulkarni", "9822011223", "Pune Station", "Shirdi", "Pilgrimage", 15, "Suresh Patil", "Per KM", 24, 12020, 12450, 10320, 1180, 0, 11500, "UPI", "Completed", "2-day Shirdi darshan family group"],
    ["TRV-002", d(67), d(65), d(64), "Mehta IT Solutions", "9811456700", "Hinjewadi Phase 2", "Mumbai Airport T2", "Corporate", 12, "Suresh Patil", "Fixed", 9500, 12465, 12810, 9500, 900, 0, 10400, "Bank Transfer", "Completed", "Team airport transfer + waiting"],
    ["TRV-003", d(54), d(51), d(49), "Sneha Deshmukh", "9765432109", "Kothrud", "Mahabaleshwar", "Outstation", 16, "Vikram Jadhav", "Per KM", 24, 12835, 13145, 7440, 1600, 240, 8800, "Cash", "Completed", "Weekend resort tour"],
    ["TRV-004", d(42), d(39), d(39), "Patil Wedding Group", "9890123456", "Hadapsar", "Lonavala", "Outstation", 17, "Suresh Patil", "Fixed", 7200, 13170, 13340, 7200, 650, 0, 7850, "UPI", "Completed", "Engagement guests shuttle"],
    ["TRV-005", d(34), d(31), d(29), "Anil Joshi", "9823009988", "Shivajinagar", "Alibaug", "Outstation", 14, "Suresh Patil", "Per KM", 25, 13360, 13780, 10500, 1900, 400, 12000, "UPI", "Completed", "3-day coastal getaway"],
    ["TRV-006", d(25), d(22), d(20), "Global Tech Pvt Ltd", "9850123123", "Magarpatta", "Nashik & Sula", "Corporate", 13, "Vikram Jadhav", "Per Day", 6200, 13805, 14320, 18600, 2200, 0, 15000, "Bank Transfer", "Completed", "Annual offsite — balance invoice sent"],
    ["TRV-007", d(16), d(13), d(11), "Kadam Family", "9763112244", "Pimpri", "Goa (North)", "Outstation", 15, "Suresh Patil", "Per KM", 25, 14345, 15325, 24500, 3800, 800, 27500, "UPI", "Completed", "Round trip family vacation"],
    ["TRV-008", d(9), d(6), d(5), "Dr. Neha Gokhale", "9822556677", "Deccan", "Bhimashankar", "Pilgrimage", 16, "Suresh Patil", "Fixed", 8800, 15350, 15610, 8800, 750, 0, 4500, "Cash", "Completed", "Balance ₹5,050 promised by Friday"],
    ["TRV-009", d(4), d(1), d(0), "Verma Events", "9921445566", "Viman Nagar", "Lavasa", "Outstation", 14, "Vikram Jadhav", "Fixed", 6500, 15625, 15765, 6500, 500, 0, 3000, "UPI", "Ongoing", "Corporate day retreat return tonight"],
    ["TRV-010", d(2), shiftDateIso(3), shiftDateIso(5), "Shah Associates", "9860778899", "Baner", "Tirupati / Kolhapur", "Pilgrimage", 17, "Suresh Patil", "Per KM", 25, null, null, 19500, 2400, 0, 5000, "UPI", "Upcoming", "Advance received, confirm driver bata"],
  ];

  const bookingIds = {};
  for (const row of sampleBookings) {
    const [code, bdate, start, end, cust, phone, pickup, drop, ttype, pax, driver, rtype, rval, skm, ekm, base, extra, disc, adv, pmode, status, notes] = row;
    const totalKm = skm !== null && ekm !== null && ekm >= skm ? round(ekm - skm, 1) : 0;
    const totalAmt = round(base + extra - disc, 2);
    const bal = round(Math.max(0, totalAmt - adv), 2);
    const pstatus = bal <= 0.01 ? "Paid" : adv > 0 ? "Partial" : "Pending";
    const created = await store.insertOne("bookings", {
      vehicle_id: defaultVid,
      booking_code: code,
      booking_date: bdate,
      trip_start_date: start,
      trip_end_date: end,
      customer_name: cust,
      customer_phone: phone,
      pickup_location: pickup,
      drop_location: drop,
      trip_type: ttype,
      passengers: pax,
      driver_name: driver,
      rate_type: rtype,
      rate_value: rval,
      start_km: skm,
      end_km: ekm,
      total_km: totalKm,
      base_fare: base,
      extra_charges: extra,
      discount: disc,
      total_amount: totalAmt,
      advance_paid: adv,
      balance_amount: bal,
      payment_mode: pmode,
      payment_status: pstatus,
      status,
      notes,
    });
    bookingIds[code] = created.id;
  }

  const sampleFuel = [
    [d(77), 12000, 62.0, 90.40, 1, "IndianOil Highway, Wakad", "Fuel Card", "Suresh Patil", "Initial full tank"],
    [d(65), 12460, 44.5, 90.50, 1, "BPCL Expressway", "UPI", "Suresh Patil", "Before Mumbai airport trip"],
    [d(51), 12840, 36.2, 90.80, 1, "HP Petrol Pump, Katraj", "Cash", "Vikram Jadhav", "Mahabaleshwar start"],
    [d(39), 13180, 33.0, 90.65, 1, "IndianOil, Chandni Chowk", "UPI", "Suresh Patil", "Before Lonavala wedding"],
    [d(30), 13590, 20.0, 91.10, 0, "HPCL, Khopoli", "Cash", "Suresh Patil", "Partial top-up on return"],
    [d(28), 13795, 39.5, 90.90, 1, "BPCL, Baner", "Fuel Card", "Suresh Patil", "Full tank after Alibaug"],
    [d(20), 14330, 52.8, 91.20, 1, "IndianOil, Nashik Rd", "UPI", "Vikram Jadhav", "Full tank after offsite"],
    [d(12), 14890, 54.0, 89.90, 1, "HPCL, Sawantwadi", "Card", "Suresh Patil", "Goa highway refill (lower diesel rate)"],
    [d(10), 15335, 43.2, 90.85, 1, "BPCL, Khed Shivapur", "Fuel Card", "Suresh Patil", "Post-Goa full tank"],
    [d(2), 15740, 38.6, 91.05, 1, "IndianOil, Wakad", "UPI", "Vikram Jadhav", "Ready for next booking"],
  ];
  for (const [fdate, odo, liters, rate, fullTank, station, pmode, filledBy, notes] of sampleFuel) {
    await store.insertOne("fuelings", {
      vehicle_id: defaultVid,
      date: fdate,
      odometer: odo,
      liters,
      rate_per_liter: rate,
      total_cost: round(liters * rate, 2),
      full_tank: fullTank,
      station,
      payment_mode: pmode,
      filled_by: filledBy,
      notes,
    });
  }

  const sampleExpenses = [
    [d(75), "Toll & FASTag", 840, 12450, "NHAI FASTag", "UPI", bookingIds["TRV-001"], "Pune-Shirdi round toll"],
    [d(75), "Driver Bata & Salary", 1200, null, "Suresh Patil", "Cash", bookingIds["TRV-001"], "2 days outstation bata"],
    [d(64), "Toll & FASTag", 640, 12810, "Expressway FASTag", "UPI", bookingIds["TRV-002"], "Mumbai Expressway both ways"],
    [d(64), "Parking", 260, null, "CSMIA T2 Parking", "Cash", bookingIds["TRV-002"], "Terminal parking"],
    [d(58), "Cleaning & Wash", 750, null, "Spark Auto Wash", "Cash", null, "Full interior & exterior detailing"],
    [d(49), "Driver Bata & Salary", 1800, 13145, "Vikram Jadhav", "Cash", bookingIds["TRV-003"], "3 days hill station bata"],
    [d(49), "Toll & FASTag", 480, null, "NHAI FASTag", "UPI", bookingIds["TRV-003"], "Khed Shivapur + entry tax"],
    [d(40), "Oil & Filter", 3450, 13160, "Force Service Centre", "Card", null, "Top-up & air filter check"],
    [d(29), "Toll & FASTag", 960, 13780, "FASTag", "UPI", bookingIds["TRV-005"], "Alibaug route tolls"],
    [d(29), "Driver Bata & Salary", 1800, null, "Suresh Patil", "Cash", bookingIds["TRV-005"], "3 days Alibaug bata"],
    [d(20), "Driver Bata & Salary", 1800, 14320, "Vikram Jadhav", "Cash", bookingIds["TRV-006"], "3 days Nashik corporate trip"],
    [d(15), "Tyres & Alignment", 1600, 14335, "MRF Tyredrome", "UPI", null, "Wheel alignment & balancing"],
    [d(11), "Toll & FASTag", 1850, 15325, "NHAI FASTag", "UPI", bookingIds["TRV-007"], "Pune-Goa highway tolls"],
    [d(11), "Driver Bata & Salary", 2400, null, "Suresh Patil", "Cash", bookingIds["TRV-007"], "3 days Goa bata + night halt"],
    [d(10), "Cleaning & Wash", 500, null, "CleanRide Wash", "Cash", null, "Post-Goa wash"],
    [d(5), "Driver Bata & Salary", 1000, 15610, "Suresh Patil", "Cash", bookingIds["TRV-008"], "Bhimashankar trip bata"],
    [d(3), "Maintenance & Repair", 2850, 15620, "Force Authorised Garage", "Card", null, "Brake pad replacement & AC gas top-up"],
    [d(1), "EMI / Loan", 18500, null, "HDFC Commercial Auto Loan", "Bank Transfer", null, "Monthly Traveller EMI"],
  ];
  for (const [edate, category, amount, odometer, vendor, pmode, bid, notes] of sampleExpenses) {
    await store.insertOne("expenses", {
      vehicle_id: defaultVid,
      date: edate,
      category,
      amount,
      odometer,
      vendor,
      payment_mode: pmode,
      booking_id: bid,
      notes,
    });
  }

  const sampleOdo = [
    [d(76), 12000, 12020, "Empty Run", "Suresh Patil", "Garage to Pune Station pickup"],
    [d(66), 12450, 12465, "Empty Run", "Suresh Patil", "Depot to Hinjewadi"],
    [d(52), 12810, 12835, "Empty Run", "Vikram Jadhav", "Return to Kothrud pickup"],
    [d(40), 13145, 13170, "Workshop", "Suresh Patil", "Service centre oil/filter check"],
    [d(21), 13780, 13805, "Empty Run", "Vikram Jadhav", "Parking to Magarpatta"],
    [d(14), 14320, 14345, "Workshop", "Suresh Patil", "Tyre alignment run + pickup"],
    [d(6), 15325, 15350, "Empty Run", "Suresh Patil", "Depot to Deccan"],
    [d(2), 15610, 15625, "Workshop", "Vikram Jadhav", "Brake pad test drive"],
  ];
  for (const [odate, skm, ekm, purpose, driver, notes] of sampleOdo) {
    await store.insertOne("odometer_logs", {
      vehicle_id: defaultVid,
      date: odate,
      start_km: skm,
      end_km: ekm,
      distance_km: round(ekm - skm, 1),
      purpose,
      driver_name: driver,
      notes,
    });
  }

  // Seed one sample Force Traveller commercial vehicle loan with 2 paid EMIs
  const loanMath = require("./loans");
  const loanStart = d(60);
  const sampleLoan = await store.insertOne("loans", {
    vehicle_id: defaultVid,
    ...loanMath.parseLoanPayload({
      lender_name: "HDFC Bank",
      loan_account_no: "CVL-482190",
      loan_type: "Commercial Vehicle Loan",
      interest_type: "Fixed",
      interest_rate: 9.5,
      principal_amount: 880000,
      tenure_months: 60,
      emi_due_day: 5,
      start_date: loanStart,
      notes: "Sample commercial vehicle loan — edit or delete anytime",
    }),
  });
  let runningP = sampleLoan.principal_amount;
  const r = 9.5 / 12 / 100;
  let totalP = 0;
  let totalI = 0;
  for (let i = 0; i < 2; i++) {
    const due = loanMath.addMonthsWithDueDay(loanStart, i, 5);
    const interest = round(runningP * r, 2);
    const principalPart = round(sampleLoan.current_emi - interest, 2);
    runningP = round(runningP - principalPart, 2);
    totalP = round(totalP + principalPart, 2);
    totalI = round(totalI + interest, 2);
    await store.insertOne("loan_payments", {
      loan_id: sampleLoan.id,
      vehicle_id: defaultVid,
      date: due,
      payment_type: "EMI",
      amount: sampleLoan.current_emi,
      principal_component: principalPart,
      interest_component: interest,
      balance_after: runningP,
      old_emi: sampleLoan.current_emi,
      new_emi: sampleLoan.current_emi,
      strategy: "",
      payment_mode: "Auto-Debit / NACH",
      reference_no: `NACH-00${i + 1}`,
      expense_id: null,
      notes: `EMI #${i + 1} paid`,
    });
  }
  await store.updateById("loans", sampleLoan.id, {
    outstanding_principal: runningP,
    total_principal_paid: totalP,
    total_interest_paid: totalI,
    paid_emis_count: 2,
    remaining_tenure_months: 58,
  });
}

async function initStore(store, seedIfEmpty = true) {
  await store.connect();
  if ((await store.count("vehicles")) === 0) {
    await store.insertOne("vehicles", {
      id: 1,
      name: "Force Traveller",
      model: "Force Traveller N New (17-Seater)",
      reg_no: "MH 12 TR 4821",
      seating_capacity: 17,
      fuel_type: "Diesel",
      opening_odometer: 12000,
      tank_capacity: 70,
      service_interval_km: 10000,
      last_service_km: 10000,
      insurance_expiry: shiftDateIso(118),
      fitness_expiry: shiftDateIso(210),
      permit_expiry: shiftDateIso(18),
      puc_expiry: shiftDateIso(42),
      tax_expiry: shiftDateIso(88),
      status: "Active",
      notes: "Update your registration number, odometer & document expiry dates in Fleet & Backup.",
    });
  }
  const initialized = await store.getMeta("seeded_once");
  const totalRows =
    (await store.count("bookings")) +
    (await store.count("fuelings")) +
    (await store.count("expenses"));
  if (seedIfEmpty && !initialized && totalRows === 0) {
    await seedSampleData(store);
    await store.setMeta("seeded_once", "1");
    await store.setMeta("is_sample_data", "1");
  }
  await store.syncCounters();
}

module.exports = {
  EXPENSE_CATEGORIES,
  todayIso,
  toFloat,
  toOptFloat,
  toInt,
  toOptInt,
  toStr,
  validateDate,
  round,
  httpError,
  parseVehicleId,
  inDateRange,
  computeFuelingMetrics,
  loadAllBusinessData,
  enrichFleet,
  getFleetVehicles,
  getDefaultVehicleId,
  resolveBodyVehicleId,
  parseVehiclePayload,
  parseBookingPayload,
  buildKmTimelineFromData,
  buildDashboard,
  makeCsv,
  seedSampleData,
  initStore,
};
