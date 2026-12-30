"use strict";

const path = require("node:path");
const express = require("express");
const auth = require("./auth");
const domain = require("./domain");
const loans = require("./loans");
const { createStore, getMongoUri } = require("./store");

const STATIC_DIR = path.join(__dirname, "..", "static");

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function createApp(options = {}) {
  const app = express();
  app.disable("x-powered-by");

  const store = options.store || createStore(options.storeOptions);
  const seedIfEmpty = options.seedIfEmpty !== undefined ? options.seedIfEmpty : true;
  let initPromise = null;

  async function ensureReady() {
    if (!initPromise) {
      initPromise = domain.initStore(store, seedIfEmpty).catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    await initPromise;
  }

  // Security headers on all responses
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");
    next();
  });

  // Ensure API responses are never cached
  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // Parse JSON payloads up to 10MB
  app.use(express.json({ limit: "10mb" }));

  // Handle malformed JSON bodies cleanly
  app.use((err, req, res, next) => {
    if (err && err.type === "entity.parse.failed") {
      return res.status(400).json({ error: "Invalid JSON body." });
    }
    if (err && err.type === "entity.too.large") {
      return res.status(413).json({ error: "Payload too large." });
    }
    next(err);
  });

  // Same-origin CSRF check on state-changing API requests
  app.use("/api", (req, res, next) => {
    if (req.method === "POST" || req.method === "PUT" || req.method === "DELETE") {
      const origin = String(req.headers.origin || "").trim();
      if (origin) {
        const host = String(req.headers["x-forwarded-host"] || req.headers.host || "")
          .split(",")[0]
          .trim()
          .toLowerCase();
        try {
          const parsed = new URL(origin);
          if (parsed.host.toLowerCase() !== host) {
            return res.status(403).json({ error: "Cross-origin request blocked." });
          }
        } catch {
          return res.status(403).json({ error: "Cross-origin request blocked." });
        }
      }
    }
    next();
  });

  // Require MongoDB Atlas on Vercel serverless
  app.use("/api", asyncHandler(async (req, res, next) => {
    if (process.env.VERCEL && !options.store && !getMongoUri()) {
      return res.status(503).json({
        error:
          "Database not configured. Create a free MongoDB Atlas cluster and add MONGODB_URI in Vercel Project Settings -> Environment Variables, then redeploy.",
      });
    }
    await ensureReady();
    next();
  }));

  async function requireAuth(req, res, next) {
    try {
      const token = auth.getSessionToken(req);
      const user = await auth.getSessionUser(store, token);
      if (!user) {
        return res.status(401).json({ error: "Authentication required. Please sign in." });
      }
      req.user = user;
      req.sessionToken = token;
      next();
    } catch (err) {
      next(err);
    }
  }

  function parseFilters(req) {
    const start = domain.validateDate(req.query.start, "") || null;
    const end = domain.validateDate(req.query.end, "") || null;
    const vehicleId = domain.parseVehicleId(req.query.vehicle_id);
    return { start, end, vehicleId };
  }

  /* ---------------- Auth Routes ---------------- */
  app.get("/api/auth/status", asyncHandler(async (req, res) => {
    await store.pruneExpiredSessions();
    const needsSetup = (await store.count("users")) === 0;
    const user = needsSetup ? null : await auth.getSessionUser(store, auth.getSessionToken(req));
    const activeSessions = user ? await store.countActiveSessions(user.id, auth.utcNowIso()) : 0;
    res.json({
      needs_setup: needsSetup,
      authenticated: Boolean(user),
      user: auth.sanitizeUser(user),
      active_sessions: activeSessions,
    });
  }));

  app.get("/api/health", asyncHandler(async (req, res) => {
    const user = await auth.getSessionUser(store, auth.getSessionToken(req));
    const payload = { ok: true, time: new Date().toISOString() };
    if (user) {
      payload.db_engine = store.engine;
      payload.db_path = store.location;
    }
    res.json(payload);
  }));

  app.post("/api/auth/setup", asyncHandler(async (req, res) => {
    if ((await store.count("users")) > 0) {
      return res.status(409).json({ error: "Admin account already exists. Please sign in." });
    }
    const username = auth.validateUsername(req.body?.username);
    const displayName = (domain.toStr(req.body?.display_name) || username).slice(0, 60);
    const password = auth.validatePassword(req.body?.password);
    if (req.body?.confirm_password !== undefined && String(req.body.confirm_password) !== password) {
      throw domain.httpError("Passwords do not match.", 400);
    }
    const user = await store.insertOne("users", {
      username,
      display_name: displayName,
      password_hash: auth.hashPassword(password),
      role: "admin",
    });
    const { token, maxAge } = await auth.createSession(store, user.id, req.headers["user-agent"] || "", true);
    res.setHeader("Set-Cookie", auth.buildSessionCookie(req, token, maxAge));
    res.status(201).json({ ok: true, user: auth.sanitizeUser(user) });
  }));

  app.post("/api/auth/login", asyncHandler(async (req, res) => {
    if ((await store.count("users")) === 0) {
      return res.status(400).json({ error: "Please complete initial account setup first.", needs_setup: true });
    }
    const ip = auth.getClientIp(req);
    const rawUsername = domain.toStr(req.body?.username).toLowerCase();
    const password = String(req.body?.password || "");
    const waitSec = auth.checkLoginRateLimit(ip, rawUsername);
    if (waitSec > 0) {
      return res.status(429).json({ error: `Too many failed login attempts. Try again in ${waitSec} seconds.` });
    }
    const user = await store.findOne("users", { username: rawUsername });
    if (!user || !auth.verifyPassword(password, user.password_hash)) {
      const lockedSec = auth.recordFailedLogin(ip, rawUsername);
      if (lockedSec > 0) {
        return res.status(429).json({
          error: `Too many failed login attempts. Account temporarily locked for ${Math.ceil(lockedSec / 60)} minutes.`,
        });
      }
      return res.status(401).json({ error: "Invalid username or password." });
    }
    auth.clearFailedLogins(ip, rawUsername);
    const remember = [true, 1, "1", "true", "on"].includes(req.body?.remember);
    const { token, maxAge } = await auth.createSession(store, user.id, req.headers["user-agent"] || "", remember);
    res.setHeader("Set-Cookie", auth.buildSessionCookie(req, token, maxAge));
    res.json({ ok: true, user: auth.sanitizeUser(user) });
  }));

  app.post("/api/auth/logout", asyncHandler(async (req, res) => {
    const token = auth.getSessionToken(req);
    if (token) await store.deleteSession(auth.hashToken(token));
    res.setHeader("Set-Cookie", auth.clearSessionCookie(req));
    res.json({ ok: true });
  }));

  // All routes below require authentication
  app.use("/api", requireAuth);

  app.post("/api/auth/change-password", asyncHandler(async (req, res) => {
    const currentPw = String(req.body?.current_password || "");
    const newPw = auth.validatePassword(req.body?.new_password);
    if (req.body?.confirm_password !== undefined && String(req.body.confirm_password) !== newPw) {
      throw domain.httpError("New passwords do not match.", 400);
    }
    const user = await store.getById("users", req.user.id);
    if (!user || !auth.verifyPassword(currentPw, user.password_hash)) {
      return res.status(400).json({ error: "Current password is incorrect." });
    }
    if (auth.verifyPassword(newPw, user.password_hash)) {
      throw domain.httpError("New password must be different from your current password.", 400);
    }
    await store.updateById("users", req.user.id, { password_hash: auth.hashPassword(newPw) });
    await store.deleteSessionsByUser(req.user.id);
    const { token, maxAge } = await auth.createSession(store, req.user.id, req.headers["user-agent"] || "", true);
    res.setHeader("Set-Cookie", auth.buildSessionCookie(req, token, maxAge));
    res.json({ ok: true, message: "Password updated. Other devices have been signed out." });
  }));

  app.post("/api/auth/logout-all", asyncHandler(async (req, res) => {
    const keepHash = req.sessionToken ? auth.hashToken(req.sessionToken) : null;
    await store.deleteSessionsByUser(req.user.id, keepHash);
    const active = await store.countActiveSessions(req.user.id, auth.utcNowIso());
    res.json({ ok: true, active_sessions: active });
  }));

  /* ---------------- Vehicles / Fleet Routes ---------------- */
  app.get("/api/vehicles", asyncHandler(async (req, res) => {
    res.json(await domain.getFleetVehicles(store));
  }));

  app.get("/api/vehicles/:id", asyncHandler(async (req, res) => {
    const fleet = await domain.getFleetVehicles(store);
    const found = fleet.find((v) => Number(v.id) === Number(req.params.id));
    if (!found) return res.status(404).json({ error: "Vehicle not found" });
    res.json(found);
  }));

  app.get("/api/vehicle", asyncHandler(async (req, res) => {
    const vid = domain.parseVehicleId(req.query.vehicle_id) ?? (await domain.getDefaultVehicleId(store));
    const fleet = await domain.getFleetVehicles(store);
    const found = fleet.find((v) => Number(v.id) === vid);
    if (!found) return res.status(404).json({ error: "Vehicle not found" });
    res.json(found);
  }));

  app.post("/api/vehicles", asyncHandler(async (req, res) => {
    const vp = domain.parseVehiclePayload(req.body || {});
    const created = await store.insertOne("vehicles", vp);
    const fleet = await domain.getFleetVehicles(store);
    res.status(201).json(fleet.find((v) => Number(v.id) === Number(created.id)) || created);
  }));

  async function handleUpdateVehicle(req, res, vid) {
    const existing = await store.getById("vehicles", vid);
    if (!existing) return res.status(404).json({ error: "Vehicle not found" });
    const vp = domain.parseVehiclePayload(req.body || {});
    await store.updateById("vehicles", vid, vp);
    const fleet = await domain.getFleetVehicles(store);
    res.json(fleet.find((v) => Number(v.id) === Number(vid)));
  }

  app.put("/api/vehicles/:id", asyncHandler(async (req, res) => {
    await handleUpdateVehicle(req, res, Number(req.params.id));
  }));

  app.put("/api/vehicle", asyncHandler(async (req, res) => {
    const vid = domain.toOptInt(req.body?.id) ?? (await domain.getDefaultVehicleId(store));
    await handleUpdateVehicle(req, res, vid);
  }));

  app.delete("/api/vehicles/:id", asyncHandler(async (req, res) => {
    const vid = Number(req.params.id);
    const fleet = await domain.getFleetVehicles(store);
    const target = fleet.find((v) => Number(v.id) === vid);
    if (!target) return res.status(404).json({ error: "Vehicle not found" });
    if (fleet.length <= 1) {
      return res.status(400).json({ error: "Cannot delete the only vehicle in your fleet." });
    }
    if (target.record_count > 0) {
      return res.status(400).json({
        error: `This vehicle has ${target.record_count} linked record(s). Mark it as Inactive instead of deleting to preserve history.`,
      });
    }
    await store.deleteById("vehicles", vid);
    res.json({ ok: true, deleted_id: vid });
  }));

  /* ---------------- Dashboard & KM Timeline ---------------- */
  app.get("/api/dashboard", asyncHandler(async (req, res) => {
    const { start, end, vehicleId } = parseFilters(req);
    res.json(await domain.buildDashboard(store, start, end, vehicleId));
  }));

  app.get("/api/km-timeline", asyncHandler(async (req, res) => {
    const { start, end, vehicleId } = parseFilters(req);
    const data = await domain.loadAllBusinessData(store);
    res.json(domain.buildKmTimelineFromData(data, start, end, vehicleId));
  }));

  /* ---------------- Bookings Routes ---------------- */
  app.get("/api/bookings", asyncHandler(async (req, res) => {
    const { start, end, vehicleId } = parseFilters(req);
    const statusFilter = domain.toStr(req.query.status);
    const payFilter = domain.toStr(req.query.payment_status);
    const search = domain.toStr(req.query.q).toLowerCase();

    const [vehicles, bookings, expenses] = await Promise.all([
      store.getAll("vehicles"),
      store.getAll("bookings"),
      store.getAll("expenses"),
    ]);
    const vehMap = new Map(vehicles.map((v) => [Number(v.id), v]));
    const expMap = new Map();
    for (const e of expenses) {
      if (e.booking_id != null) {
        const bid = Number(e.booking_id);
        expMap.set(bid, domain.round((expMap.get(bid) || 0) + domain.toFloat(e.amount), 2));
      }
    }

    const rows = bookings
      .filter((b) => {
        if (vehicleId !== null && Number(b.vehicle_id) !== vehicleId) return false;
        if (!domain.inDateRange(b.trip_start_date, start, end)) return false;
        if (statusFilter && statusFilter !== "All" && b.status !== statusFilter) return false;
        if (payFilter && payFilter !== "All" && b.payment_status !== payFilter) return false;
        if (search) {
          const v = vehMap.get(Number(b.vehicle_id)) || {};
          const hay = [
            b.customer_name, b.customer_phone, b.pickup_location, b.drop_location,
            b.booking_code, b.driver_name, v.reg_no, v.name,
          ].map((x) => String(x || "").toLowerCase()).join(" ");
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .map((b) => {
        const v = vehMap.get(Number(b.vehicle_id)) || {};
        return {
          ...b,
          vehicle_name: v.name || "",
          vehicle_reg_no: v.reg_no || "",
          vehicle_model: v.model || "",
          linked_expenses: expMap.get(Number(b.id)) || 0,
        };
      })
      .sort((a, b) => String(b.trip_start_date || "").localeCompare(String(a.trip_start_date || "")) || Number(b.id) - Number(a.id));

    res.json(rows);
  }));

  app.get("/api/bookings/:id", asyncHandler(async (req, res) => {
    const bid = Number(req.params.id);
    const b = await store.getById("bookings", bid);
    if (!b) return res.status(404).json({ error: "Booking not found" });
    const [veh, expenses] = await Promise.all([
      store.getById("vehicles", b.vehicle_id),
      store.getAll("expenses"),
    ]);
    const linked = expenses
      .filter((e) => Number(e.booking_id) === bid)
      .sort((a, c) => String(c.date || "").localeCompare(String(a.date || "")));
    res.json({
      ...b,
      vehicle_name: veh?.name || "",
      vehicle_reg_no: veh?.reg_no || "",
      vehicle_model: veh?.model || "",
      expenses: linked,
      linked_expenses: domain.round(linked.reduce((s, e) => s + domain.toFloat(e.amount), 0), 2),
    });
  }));

  app.post("/api/bookings", asyncHandler(async (req, res) => {
    const vid = await domain.resolveBodyVehicleId(store, req.body?.vehicle_id);
    const allBookings = await store.getAll("bookings");
    const payload = domain.parseBookingPayload(req.body || {}, null, allBookings);
    const created = await store.insertOne("bookings", { vehicle_id: vid, ...payload });
    await store.setMeta("is_sample_data", "0");
    res.status(201).json(created);
  }));

  app.put("/api/bookings/:id", asyncHandler(async (req, res) => {
    const bid = Number(req.params.id);
    const existing = await store.getById("bookings", bid);
    if (!existing) return res.status(404).json({ error: "Booking not found" });
    const vid = await domain.resolveBodyVehicleId(store, req.body?.vehicle_id ?? existing.vehicle_id);
    const payload = domain.parseBookingPayload(req.body || {}, existing.booking_code);
    const updated = await store.updateById("bookings", bid, { vehicle_id: vid, ...payload });
    res.json(updated);
  }));

  app.post("/api/bookings/:id/mark-paid", asyncHandler(async (req, res) => {
    const bid = Number(req.params.id);
    const existing = await store.getById("bookings", bid);
    if (!existing) return res.status(404).json({ error: "Booking not found" });
    const pmode = domain.toStr(req.body?.payment_mode, existing.payment_mode || "UPI");
    const updated = await store.updateById("bookings", bid, {
      advance_paid: existing.total_amount,
      balance_amount: 0,
      payment_status: "Paid",
      payment_mode: pmode,
    });
    res.json(updated);
  }));

  app.delete("/api/bookings/:id", asyncHandler(async (req, res) => {
    const bid = Number(req.params.id);
    const ok = await store.deleteById("bookings", bid);
    if (!ok) return res.status(404).json({ error: "Booking not found" });
    // Mirror SQLite ON DELETE SET NULL for expenses.booking_id
    await store.updateMany("expenses", { booking_id: bid }, { booking_id: null });
    res.json({ ok: true, deleted_id: bid });
  }));

  /* ---------------- Fuelings Routes ---------------- */
  app.get("/api/fuelings", asyncHandler(async (req, res) => {
    const { start, end, vehicleId } = parseFilters(req);
    const [vehicles, allFuel] = await Promise.all([store.getAll("vehicles"), store.getAll("fuelings")]);
    const vehMap = new Map(vehicles.map((v) => [Number(v.id), v]));
    const scoped = allFuel
      .filter((f) => vehicleId === null || Number(f.vehicle_id) === vehicleId)
      .map((f) => {
        const v = vehMap.get(Number(f.vehicle_id)) || {};
        return { ...f, vehicle_name: v.name || "", vehicle_reg_no: v.reg_no || "" };
      });
    const enriched = domain.computeFuelingMetrics(scoped);
    res.json(enriched.filter((f) => domain.inDateRange(f.date, start, end)));
  }));

  app.post("/api/fuelings", asyncHandler(async (req, res) => {
    const body = req.body || {};
    const fdate = domain.validateDate(body.date, domain.todayIso());
    const odo = domain.toOptFloat(body.odometer);
    const liters = domain.toOptFloat(body.liters);
    let rate = domain.toOptFloat(body.rate_per_liter);
    if (odo === null || odo < 0) throw domain.httpError("Valid odometer reading is required.", 400);
    if (liters === null || liters <= 0) throw domain.httpError("Liters filled must be greater than 0.", 400);
    if (rate === null || rate <= 0) {
      const tc = domain.toOptFloat(body.total_cost);
      if (tc !== null && tc > 0) rate = domain.round(tc / liters, 2);
      else throw domain.httpError("Rate per liter (or total cost) must be greater than 0.", 400);
    }
    let totalCost = domain.round(domain.toFloat(body.total_cost, liters * rate) || liters * rate, 2);
    if (!(Math.abs(totalCost - liters * rate) > 1 && body.total_cost)) {
      totalCost = domain.round(liters * rate, 2);
    }
    const vid = await domain.resolveBodyVehicleId(store, body.vehicle_id);
    const fullTank = [true, 1, "1", "true", "on"].includes(body.full_tank ?? true) ? 1 : 0;
    const created = await store.insertOne("fuelings", {
      vehicle_id: vid,
      date: fdate,
      odometer: domain.round(odo, 1),
      liters: domain.round(liters, 2),
      rate_per_liter: domain.round(rate, 2),
      total_cost: totalCost,
      full_tank: fullTank,
      station: domain.toStr(body.station),
      payment_mode: domain.toStr(body.payment_mode, "UPI"),
      filled_by: domain.toStr(body.filled_by),
      notes: domain.toStr(body.notes),
    });
    await store.setMeta("is_sample_data", "0");
    const enriched = domain.computeFuelingMetrics(await store.getAll("fuelings"));
    res.status(201).json(enriched.find((r) => Number(r.id) === Number(created.id)) || created);
  }));

  app.put("/api/fuelings/:id", asyncHandler(async (req, res) => {
    const fid = Number(req.params.id);
    const existing = await store.getById("fuelings", fid);
    if (!existing) return res.status(404).json({ error: "Fuel entry not found" });
    const body = req.body || {};
    const vid = await domain.resolveBodyVehicleId(store, body.vehicle_id ?? existing.vehicle_id);
    const fdate = domain.validateDate(body.date, domain.todayIso());
    const odo = domain.toOptFloat(body.odometer);
    const liters = domain.toOptFloat(body.liters);
    const rate = domain.toOptFloat(body.rate_per_liter);
    if (odo === null || odo < 0 || liters === null || liters <= 0 || rate === null || rate <= 0) {
      throw domain.httpError("Valid odometer, liters, and rate per liter are required.", 400);
    }
    const fullTank = [true, 1, "1", "true", "on"].includes(body.full_tank ?? true) ? 1 : 0;
    await store.updateById("fuelings", fid, {
      vehicle_id: vid,
      date: fdate,
      odometer: domain.round(odo, 1),
      liters: domain.round(liters, 2),
      rate_per_liter: domain.round(rate, 2),
      total_cost: domain.round(liters * rate, 2),
      full_tank: fullTank,
      station: domain.toStr(body.station),
      payment_mode: domain.toStr(body.payment_mode, "UPI"),
      filled_by: domain.toStr(body.filled_by),
      notes: domain.toStr(body.notes),
    });
    const enriched = domain.computeFuelingMetrics(await store.getAll("fuelings"));
    res.json(enriched.find((r) => Number(r.id) === fid));
  }));

  app.delete("/api/fuelings/:id", asyncHandler(async (req, res) => {
    const fid = Number(req.params.id);
    const ok = await store.deleteById("fuelings", fid);
    if (!ok) return res.status(404).json({ error: "Record not found" });
    res.json({ ok: true, deleted_id: fid });
  }));

  /* ---------------- Expenses Routes ---------------- */
  app.get("/api/expenses", asyncHandler(async (req, res) => {
    const { start, end, vehicleId } = parseFilters(req);
    const cat = domain.toStr(req.query.category);
    const search = domain.toStr(req.query.q).toLowerCase();
    const [vehicles, bookings, expenses] = await Promise.all([
      store.getAll("vehicles"),
      store.getAll("bookings"),
      store.getAll("expenses"),
    ]);
    const vehMap = new Map(vehicles.map((v) => [Number(v.id), v]));
    const bookMap = new Map(bookings.map((b) => [Number(b.id), b]));

    const rows = expenses
      .filter((e) => {
        if (vehicleId !== null && Number(e.vehicle_id) !== vehicleId) return false;
        if (!domain.inDateRange(e.date, start, end)) return false;
        if (cat && cat !== "All" && e.category !== cat) return false;
        if (search) {
          const v = vehMap.get(Number(e.vehicle_id)) || {};
          const b = e.booking_id != null ? bookMap.get(Number(e.booking_id)) || {} : {};
          const hay = [e.vendor, e.notes, e.category, b.customer_name, v.reg_no, v.name]
            .map((x) => String(x || "").toLowerCase())
            .join(" ");
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .map((e) => {
        const v = vehMap.get(Number(e.vehicle_id)) || {};
        const b = e.booking_id != null ? bookMap.get(Number(e.booking_id)) || {} : {};
        return {
          ...e,
          booking_code: b.booking_code || null,
          booking_customer: b.customer_name || null,
          vehicle_name: v.name || "",
          vehicle_reg_no: v.reg_no || "",
        };
      })
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.id) - Number(a.id));

    res.json(rows);
  }));

  app.post("/api/expenses", asyncHandler(async (req, res) => {
    const body = req.body || {};
    const amt = domain.toOptFloat(body.amount);
    if (amt === null || amt <= 0) throw domain.httpError("Expense amount must be greater than 0.", 400);
    const vid = await domain.resolveBodyVehicleId(store, body.vehicle_id);
    const created = await store.insertOne("expenses", {
      vehicle_id: vid,
      date: domain.validateDate(body.date, domain.todayIso()),
      category: domain.toStr(body.category, "Other"),
      amount: domain.round(amt, 2),
      odometer: domain.toOptFloat(body.odometer),
      vendor: domain.toStr(body.vendor),
      payment_mode: domain.toStr(body.payment_mode, "Cash"),
      booking_id: domain.toOptInt(body.booking_id),
      notes: domain.toStr(body.notes),
    });
    await store.setMeta("is_sample_data", "0");
    res.status(201).json(created);
  }));

  app.put("/api/expenses/:id", asyncHandler(async (req, res) => {
    const eid = Number(req.params.id);
    const existing = await store.getById("expenses", eid);
    if (!existing) return res.status(404).json({ error: "Expense not found" });
    const body = req.body || {};
    const amt = domain.toOptFloat(body.amount);
    if (amt === null || amt <= 0) throw domain.httpError("Expense amount must be greater than 0.", 400);
    const vid = await domain.resolveBodyVehicleId(store, body.vehicle_id ?? existing.vehicle_id);
    const updated = await store.updateById("expenses", eid, {
      vehicle_id: vid,
      date: domain.validateDate(body.date, domain.todayIso()),
      category: domain.toStr(body.category, "Other"),
      amount: domain.round(amt, 2),
      odometer: domain.toOptFloat(body.odometer),
      vendor: domain.toStr(body.vendor),
      payment_mode: domain.toStr(body.payment_mode, "Cash"),
      booking_id: domain.toOptInt(body.booking_id),
      notes: domain.toStr(body.notes),
    });
    res.json(updated);
  }));

  app.delete("/api/expenses/:id", asyncHandler(async (req, res) => {
    const eid = Number(req.params.id);
    const ok = await store.deleteById("expenses", eid);
    if (!ok) return res.status(404).json({ error: "Record not found" });
    res.json({ ok: true, deleted_id: eid });
  }));

  /* ---------------- Odometer Logs Routes ---------------- */
  app.get("/api/odometer-logs", asyncHandler(async (req, res) => {
    const { start, end, vehicleId } = parseFilters(req);
    const [vehicles, logs] = await Promise.all([store.getAll("vehicles"), store.getAll("odometer_logs")]);
    const vehMap = new Map(vehicles.map((v) => [Number(v.id), v]));
    const rows = logs
      .filter((o) => (vehicleId === null || Number(o.vehicle_id) === vehicleId) && domain.inDateRange(o.date, start, end))
      .map((o) => {
        const v = vehMap.get(Number(o.vehicle_id)) || {};
        return { ...o, vehicle_name: v.name || "", vehicle_reg_no: v.reg_no || "" };
      })
      .sort((a, b) =>
        String(b.date || "").localeCompare(String(a.date || "")) ||
        domain.toFloat(b.end_km) - domain.toFloat(a.end_km) ||
        Number(b.id) - Number(a.id)
      );
    res.json(rows);
  }));

  app.post("/api/odometer-logs", asyncHandler(async (req, res) => {
    const body = req.body || {};
    const skm = domain.toOptFloat(body.start_km);
    const ekm = domain.toOptFloat(body.end_km);
    if (skm === null || ekm === null) throw domain.httpError("Both Start KM and End KM are required.", 400);
    if (ekm < skm) throw domain.httpError("End KM cannot be less than Start KM.", 400);
    const vid = await domain.resolveBodyVehicleId(store, body.vehicle_id);
    const created = await store.insertOne("odometer_logs", {
      vehicle_id: vid,
      date: domain.validateDate(body.date, domain.todayIso()),
      start_km: domain.round(skm, 1),
      end_km: domain.round(ekm, 1),
      distance_km: domain.round(ekm - skm, 1),
      purpose: domain.toStr(body.purpose, "Empty Run"),
      driver_name: domain.toStr(body.driver_name),
      notes: domain.toStr(body.notes),
    });
    await store.setMeta("is_sample_data", "0");
    res.status(201).json(created);
  }));

  app.put("/api/odometer-logs/:id", asyncHandler(async (req, res) => {
    const oid = Number(req.params.id);
    const existing = await store.getById("odometer_logs", oid);
    if (!existing) return res.status(404).json({ error: "KM log not found" });
    const body = req.body || {};
    const skm = domain.toOptFloat(body.start_km);
    const ekm = domain.toOptFloat(body.end_km);
    if (skm === null || ekm === null || ekm < skm) {
      throw domain.httpError("Valid Start KM and End KM (End >= Start) are required.", 400);
    }
    const vid = await domain.resolveBodyVehicleId(store, body.vehicle_id ?? existing.vehicle_id);
    const updated = await store.updateById("odometer_logs", oid, {
      vehicle_id: vid,
      date: domain.validateDate(body.date, domain.todayIso()),
      start_km: domain.round(skm, 1),
      end_km: domain.round(ekm, 1),
      distance_km: domain.round(ekm - skm, 1),
      purpose: domain.toStr(body.purpose, "Empty Run"),
      driver_name: domain.toStr(body.driver_name),
      notes: domain.toStr(body.notes),
    });
    res.json(updated);
  }));

  app.delete("/api/odometer-logs/:id", asyncHandler(async (req, res) => {
    const oid = Number(req.params.id);
    const ok = await store.deleteById("odometer_logs", oid);
    if (!ok) return res.status(404).json({ error: "Record not found" });
    res.json({ ok: true, deleted_id: oid });
  }));

  /* ---------------- Loans & EMIs Routes ---------------- */
  async function syncLoanFromPayments(loanId) {
    const loan = await store.getById("loans", loanId);
    if (!loan) return null;
    const allPayments = (await store.getAll("loan_payments")).filter((p) => Number(p.loan_id) === Number(loanId));
    const computed = loans.replayLoanState(loan, allPayments);
    const updated = await store.updateById("loans", loanId, computed);
    const veh = await store.getById("vehicles", updated.vehicle_id);
    return loans.enrichLoan(updated, veh, allPayments);
  }

  app.get("/api/loans", asyncHandler(async (req, res) => {
    const { vehicleId } = parseFilters(req);
    const data = await domain.loadAllBusinessData(store);
    const vehMap = new Map(data.vehicles.map((v) => [Number(v.id), v]));
    const enriched = data.loans
      .filter((l) => vehicleId === null || Number(l.vehicle_id) === vehicleId)
      .map((l) => {
        const lp = data.loanPayments.filter((p) => Number(p.loan_id) === Number(l.id));
        return loans.enrichLoan(l, vehMap.get(Number(l.vehicle_id)) || null, lp);
      })
      .sort((a, b) => {
        if ((a.status || "Active") !== (b.status || "Active")) {
          return (a.status || "Active") === "Active" ? -1 : 1;
        }
        return String(a.next_due_date || "9999").localeCompare(String(b.next_due_date || "9999"));
      });
    res.json({
      loans: enriched,
      summary: loans.summarizeLoans(enriched),
      loan_types: loans.LOAN_TYPES,
      interest_types: loans.INTEREST_TYPES,
    });
  }));

  app.get("/api/loans/:id", asyncHandler(async (req, res) => {
    const lid = Number(req.params.id);
    const loan = await store.getById("loans", lid);
    if (!loan) return res.status(404).json({ error: "Loan not found" });
    const [veh, allPayments] = await Promise.all([
      store.getById("vehicles", loan.vehicle_id),
      store.getAll("loan_payments"),
    ]);
    const payments = allPayments
      .filter((p) => Number(p.loan_id) === lid)
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.id) - Number(a.id));
    const enriched = loans.enrichLoan(loan, veh, payments);
    res.json({
      loan: enriched,
      payments,
      pending_schedule: loans.buildPendingSchedule(enriched, 120),
    });
  }));

  app.post("/api/loans", asyncHandler(async (req, res) => {
    const vid = await domain.resolveBodyVehicleId(store, req.body?.vehicle_id);
    const payload = loans.parseLoanPayload(req.body || {});
    const created = await store.insertOne("loans", { vehicle_id: vid, ...payload });
    await store.setMeta("is_sample_data", "0");
    const veh = await store.getById("vehicles", vid);
    res.status(201).json(loans.enrichLoan(created, veh, []));
  }));

  app.put("/api/loans/:id", asyncHandler(async (req, res) => {
    const lid = Number(req.params.id);
    const existing = await store.getById("loans", lid);
    if (!existing) return res.status(404).json({ error: "Loan not found" });
    const vid = await domain.resolveBodyVehicleId(store, req.body?.vehicle_id ?? existing.vehicle_id);
    const patch = loans.parseLoanPayload(req.body || {}, existing);
    const existingPayments = (await store.getAll("loan_payments")).filter((p) => Number(p.loan_id) === lid);
    await store.updateById("loans", lid, { vehicle_id: vid, ...patch });
    // If vehicle changed, keep payment records linked to the same vehicle
    if (vid !== Number(existing.vehicle_id) && existingPayments.length > 0) {
      await store.updateMany("loan_payments", { loan_id: lid }, { vehicle_id: vid });
    }
    const synced = await syncLoanFromPayments(lid);
    res.json(synced);
  }));

  app.delete("/api/loans/:id", asyncHandler(async (req, res) => {
    const lid = Number(req.params.id);
    const ok = await store.deleteById("loans", lid);
    if (!ok) return res.status(404).json({ error: "Loan not found" });
    const payments = (await store.getAll("loan_payments")).filter((p) => Number(p.loan_id) === lid);
    for (const p of payments) {
      await store.deleteById("loan_payments", p.id);
    }
    res.json({ ok: true, deleted_id: lid });
  }));

  app.post("/api/loans/:id/pay-emi", asyncHandler(async (req, res) => {
    const lid = Number(req.params.id);
    const loan = await store.getById("loans", lid);
    if (!loan) return res.status(404).json({ error: "Loan not found" });
    if ((loan.status || "Active") === "Closed" || domain.toFloat(loan.outstanding_principal) <= 0.01) {
      throw domain.httpError("This loan is already closed.", 400);
    }
    const body = req.body || {};
    const payDate = domain.validateDate(body.date, domain.todayIso());
    const pmode = domain.toStr(body.payment_mode, "Auto-Debit / NACH");
    const refNo = domain.toStr(body.reference_no);
    const notes = domain.toStr(body.notes);
    const logExpense = [true, 1, "1", "true", "on"].includes(body.log_expense ?? true);

    const r = Math.max(0, domain.toFloat(loan.interest_rate)) / 12 / 100;
    const interestComp = domain.round(domain.toFloat(loan.outstanding_principal) * r, 2);
    const defaultEmi = domain.round(domain.toFloat(loan.current_emi), 2);
    const rawAmt = domain.toOptFloat(body.amount);
    const amt = rawAmt !== null && rawAmt > 0 ? domain.round(rawAmt, 2) : defaultEmi;

    if (amt <= interestComp && domain.toFloat(loan.outstanding_principal) > 0.01) {
      throw domain.httpError(
        `EMI amount must exceed monthly interest (₹${interestComp.toLocaleString("en-IN")}) to reduce principal.`,
        400
      );
    }
    const maxPayoff = domain.round(domain.toFloat(loan.outstanding_principal) + interestComp, 2);
    const finalAmt = Math.min(amt, maxPayoff);
    const principalComp = domain.round(Math.max(0, finalAmt - interestComp), 2);
    const balAfter = domain.round(Math.max(0, domain.toFloat(loan.outstanding_principal) - principalComp), 2);

    let expenseId = null;
    if (logExpense) {
      const exp = await store.insertOne("expenses", {
        vehicle_id: loan.vehicle_id,
        date: payDate,
        category: "EMI / Loan",
        amount: finalAmt,
        odometer: null,
        vendor: loan.lender_name,
        payment_mode: pmode,
        booking_id: null,
        notes: `${loan.lender_name} EMI #${domain.toInt(loan.paid_emis_count) + 1}${refNo ? ` · Ref: ${refNo}` : ""}`,
      });
      expenseId = exp.id;
    }

    const payment = await store.insertOne("loan_payments", {
      loan_id: lid,
      vehicle_id: loan.vehicle_id,
      date: payDate,
      payment_type: "EMI",
      amount: finalAmt,
      principal_component: principalComp,
      interest_component: interestComp,
      balance_after: balAfter,
      old_emi: defaultEmi,
      new_emi: balAfter <= 0.01 ? 0 : defaultEmi,
      strategy: "",
      payment_mode: pmode,
      reference_no: refNo,
      expense_id: expenseId,
      notes: notes || `EMI #${domain.toInt(loan.paid_emis_count) + 1}`,
    });

    await store.setMeta("is_sample_data", "0");
    const updatedLoan = await syncLoanFromPayments(lid);
    res.status(201).json({ ok: true, payment, loan: updatedLoan });
  }));

  app.post("/api/loans/:id/part-payment", asyncHandler(async (req, res) => {
    const lid = Number(req.params.id);
    const loan = await store.getById("loans", lid);
    if (!loan) return res.status(404).json({ error: "Loan not found" });
    if ((loan.status || "Active") === "Closed" || domain.toFloat(loan.outstanding_principal) <= 0.01) {
      throw domain.httpError("This loan is already closed.", 400);
    }
    const body = req.body || {};
    const extraAmt = domain.toOptFloat(body.amount);
    if (extraAmt === null || extraAmt <= 0) {
      throw domain.httpError("Part-payment amount must be greater than 0.", 400);
    }
    const strategy = body.strategy === "reduce_tenure" ? "reduce_tenure" : "reduce_emi";
    const payDate = domain.validateDate(body.date, domain.todayIso());
    const pmode = domain.toStr(body.payment_mode, "Bank Transfer");
    const refNo = domain.toStr(body.reference_no);
    const notes = domain.toStr(body.notes);
    const logExpense = [true, 1, "1", "true", "on"].includes(body.log_expense ?? true);

    const preview = loans.previewPartPayment(loan, extraAmt, strategy);
    const appliedAmt = preview.extra_amount;

    let expenseId = null;
    if (logExpense) {
      const label = preview.closes_loan ? "Loan Foreclosure" : "Loan Part-Payment";
      const exp = await store.insertOne("expenses", {
        vehicle_id: loan.vehicle_id,
        date: payDate,
        category: "EMI / Loan",
        amount: appliedAmt,
        odometer: null,
        vendor: loan.lender_name,
        payment_mode: pmode,
        booking_id: null,
        notes: `${loan.lender_name} ${label}${refNo ? ` · Ref: ${refNo}` : ""}`,
      });
      expenseId = exp.id;
    }

    const payment = await store.insertOne("loan_payments", {
      loan_id: lid,
      vehicle_id: loan.vehicle_id,
      date: payDate,
      payment_type: preview.closes_loan ? "Foreclosure" : "Part-Payment",
      amount: appliedAmt,
      principal_component: appliedAmt,
      interest_component: 0,
      balance_after: preview.new_principal,
      old_emi: preview.old_emi,
      new_emi: preview.new_emi,
      strategy,
      payment_mode: pmode,
      reference_no: refNo,
      expense_id: expenseId,
      notes:
        notes ||
        (preview.closes_loan
          ? "Full loan foreclosure"
          : strategy === "reduce_emi"
            ? `Lump-sum prepayment — EMI reduced ₹${preview.old_emi} → ₹${preview.new_emi}`
            : `Lump-sum prepayment — tenure reduced ${preview.old_remaining_months} → ${preview.new_remaining_months} mo`),
    });

    await store.setMeta("is_sample_data", "0");
    const updatedLoan = await syncLoanFromPayments(lid);
    res.status(201).json({ ok: true, payment, preview, loan: updatedLoan });
  }));

  app.post("/api/loans/:id/update-rate", asyncHandler(async (req, res) => {
    const lid = Number(req.params.id);
    const loan = await store.getById("loans", lid);
    if (!loan) return res.status(404).json({ error: "Loan not found" });
    if ((loan.status || "Active") === "Closed") {
      throw domain.httpError("Cannot update interest rate on a closed loan.", 400);
    }
    const body = req.body || {};
    const newRate = domain.toOptFloat(body.new_rate);
    if (newRate === null || newRate < 0 || newRate > 60) {
      throw domain.httpError("Enter a valid annual interest rate between 0% and 60%.", 400);
    }
    const oldRate = domain.round(domain.toFloat(loan.interest_rate), 2);
    const cleanNewRate = domain.round(newRate, 2);
    if (cleanNewRate === oldRate) {
      throw domain.httpError("New interest rate must be different from the current rate.", 400);
    }
    const effDate = domain.validateDate(body.date, domain.todayIso());
    const oldEmi = domain.round(domain.toFloat(loan.current_emi), 2);
    const newEmi = loans.calcEmi(loan.outstanding_principal, cleanNewRate, Math.max(1, loan.remaining_tenure_months));

    const payment = await store.insertOne("loan_payments", {
      loan_id: lid,
      vehicle_id: loan.vehicle_id,
      date: effDate,
      payment_type: "Rate Change",
      amount: 0,
      principal_component: 0,
      interest_component: 0,
      balance_after: domain.round(domain.toFloat(loan.outstanding_principal), 2),
      old_emi: oldEmi,
      new_emi: newEmi,
      old_rate: oldRate,
      new_rate: cleanNewRate,
      strategy: "",
      payment_mode: "",
      reference_no: "",
      expense_id: null,
      notes: domain.toStr(body.notes) || `Floating rate changed ${oldRate}% → ${cleanNewRate}%`,
    });

    await store.setMeta("is_sample_data", "0");
    const updatedLoan = await syncLoanFromPayments(lid);
    res.status(201).json({ ok: true, payment, loan: updatedLoan });
  }));

  app.delete("/api/loans/:id/payments/:paymentId", asyncHandler(async (req, res) => {
    const lid = Number(req.params.id);
    const pid = Number(req.params.paymentId);
    const payment = await store.getById("loan_payments", pid);
    if (!payment || Number(payment.loan_id) !== lid) {
      return res.status(404).json({ error: "Loan payment record not found" });
    }
    await store.deleteById("loan_payments", pid);
    if (payment.expense_id != null) {
      await store.deleteById("expenses", payment.expense_id);
    }
    const updatedLoan = await syncLoanFromPayments(lid);
    res.json({ ok: true, deleted_id: pid, loan: updatedLoan });
  }));

  /* ---------------- Sample Data / Clear / Backup / Restore ---------------- */
  app.post("/api/sample-data", asyncHandler(async (req, res) => {
    await domain.seedSampleData(store);
    await store.setMeta("is_sample_data", "1");
    res.json({ ok: true, message: "Sample Force Traveller data loaded." });
  }));

  app.post("/api/clear-data", asyncHandler(async (req, res) => {
    await Promise.all([
      store.clearCollection("expenses"),
      store.clearCollection("bookings"),
      store.clearCollection("fuelings"),
      store.clearCollection("odometer_logs"),
      store.clearCollection("loan_payments"),
      store.clearCollection("loans"),
    ]);
    if (req.body && req.body.opening_odometer !== undefined && req.body.opening_odometer !== null) {
      const odo = Math.max(0, domain.toFloat(req.body.opening_odometer, 0));
      const defaultVid = await domain.getDefaultVehicleId(store);
      await store.updateById("vehicles", defaultVid, { opening_odometer: odo, last_service_km: odo });
    }
    await store.setMeta("is_sample_data", "0");
    await store.setMeta("seeded_once", "1");
    res.json({ ok: true, message: "All records cleared. Ready for your live data." });
  }));

  app.get("/api/backup", asyncHandler(async (req, res) => {
    const data = await domain.loadAllBusinessData(store);
    const snapshot = {
      exported_at: new Date().toISOString(),
      version: 3,
      vehicles: data.vehicles,
      bookings: [...data.bookings].sort((a, b) => Number(a.id) - Number(b.id)),
      fuelings: [...data.fuelings].sort((a, b) => Number(a.id) - Number(b.id)),
      expenses: [...data.expenses].sort((a, b) => Number(a.id) - Number(b.id)),
      odometer_logs: [...data.odoLogs].sort((a, b) => Number(a.id) - Number(b.id)),
      loans: [...data.loans].sort((a, b) => Number(a.id) - Number(b.id)),
      loan_payments: [...data.loanPayments].sort((a, b) => Number(a.id) - Number(b.id)),
    };
    const fname = `traveller-backup-${domain.todayIso()}.json`;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
    res.send(JSON.stringify(snapshot, null, 2));
  }));

  app.post("/api/restore", asyncHandler(async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || !Array.isArray(body.bookings) || !Array.isArray(body.fuelings)) {
      throw domain.httpError("Invalid backup JSON file.", 400);
    }

    if (Array.isArray(body.vehicles) && body.vehicles.length > 0) {
      const cleanVehicles = body.vehicles.map((v, idx) => {
        const vp = domain.parseVehiclePayload({ name: v.name || "Force Traveller", ...v });
        return { ...vp, id: domain.toOptInt(v.id) || idx + 1 };
      });
      await store.replaceCollection("vehicles", cleanVehicles);
    }

    const currentVehicles = await store.getAll("vehicles");
    const validVids = new Set(currentVehicles.map((v) => Number(v.id)));
    const fallbackVid = await domain.getDefaultVehicleId(store);
    const pickVid = (raw) => {
      const cand = domain.toOptInt(raw);
      return cand !== null && validVids.has(cand) ? cand : fallbackVid;
    };

    const cleanBookings = (body.bookings || []).map((b, idx) => ({
      ...b,
      id: domain.toOptInt(b.id) || idx + 1,
      vehicle_id: pickVid(b.vehicle_id),
    }));
    const cleanFuelings = (body.fuelings || []).map((f, idx) => ({
      ...f,
      id: domain.toOptInt(f.id) || idx + 1,
      vehicle_id: pickVid(f.vehicle_id),
    }));
    const cleanExpenses = (body.expenses || []).map((e, idx) => ({
      ...e,
      id: domain.toOptInt(e.id) || idx + 1,
      vehicle_id: pickVid(e.vehicle_id),
    }));
    const cleanOdo = (body.odometer_logs || []).map((o, idx) => ({
      ...o,
      id: domain.toOptInt(o.id) || idx + 1,
      vehicle_id: pickVid(o.vehicle_id),
    }));

    const cleanLoans = (body.loans || []).map((l, idx) => ({
      ...l,
      id: domain.toOptInt(l.id) || idx + 1,
      vehicle_id: pickVid(l.vehicle_id),
    }));
    const validLoanIds = new Set(cleanLoans.map((l) => Number(l.id)));
    const cleanLoanPayments = (body.loan_payments || [])
      .filter((lp) => validLoanIds.has(Number(lp.loan_id)))
      .map((lp, idx) => ({
        ...lp,
        id: domain.toOptInt(lp.id) || idx + 1,
        vehicle_id: pickVid(lp.vehicle_id),
      }));

    await Promise.all([
      store.replaceCollection("bookings", cleanBookings),
      store.replaceCollection("fuelings", cleanFuelings),
      store.replaceCollection("expenses", cleanExpenses),
      store.replaceCollection("odometer_logs", cleanOdo),
      store.replaceCollection("loans", cleanLoans),
      store.replaceCollection("loan_payments", cleanLoanPayments),
    ]);
    await store.syncCounters();
    await store.setMeta("is_sample_data", "0");
    res.json({ ok: true, message: "Database restored successfully." });
  }));

  /* ---------------- CSV Exports ---------------- */
  app.get("/api/export/:kind.csv", asyncHandler(async (req, res) => {
    const { start, end, vehicleId } = parseFilters(req);
    const kind = req.params.kind;
    const data = await domain.loadAllBusinessData(store);
    const vehMap = new Map(data.vehicles.map((v) => [Number(v.id), v]));
    const bookMap = new Map(data.bookings.map((b) => [Number(b.id), b]));
    const vLbl = (vid) => {
      const v = vehMap.get(Number(vid)) || {};
      return v.reg_no || v.name || "";
    };
    const today = domain.todayIso();

    let buf = null;
    let filename = `${kind}-${today}.csv`;

    if (kind === "bookings") {
      const rows = data.bookings
        .filter((b) => (vehicleId === null || Number(b.vehicle_id) === vehicleId) && domain.inDateRange(b.trip_start_date, start, end))
        .sort((a, b) => String(b.trip_start_date || "").localeCompare(String(a.trip_start_date || "")));
      buf = domain.makeCsv(
        [
          "Vehicle", "Booking Code", "Booking Date", "Trip Start", "Trip End", "Customer", "Phone",
          "Pickup", "Drop", "Type", "Passengers", "Driver", "Rate Type", "Rate",
          "Start KM", "End KM", "Total KM", "Base Fare (₹)", "Extra Charges (₹)",
          "Discount (₹)", "Total Amount (₹)", "Paid (₹)", "Balance (₹)", "Payment Mode",
          "Payment Status", "Trip Status", "Notes",
        ],
        rows.map((r) => [
          vLbl(r.vehicle_id), r.booking_code, r.booking_date, r.trip_start_date, r.trip_end_date,
          r.customer_name, r.customer_phone, r.pickup_location, r.drop_location,
          r.trip_type, r.passengers, r.driver_name, r.rate_type, r.rate_value,
          r.start_km, r.end_km, r.total_km, r.base_fare, r.extra_charges,
          r.discount, r.total_amount, r.advance_paid, r.balance_amount,
          r.payment_mode, r.payment_status, r.status, r.notes,
        ])
      );
    } else if (kind === "fuelings") {
      const scoped = data.fuelings.filter((f) => vehicleId === null || Number(f.vehicle_id) === vehicleId);
      const enriched = domain.computeFuelingMetrics(scoped).filter((f) => domain.inDateRange(f.date, start, end));
      buf = domain.makeCsv(
        [
          "Vehicle", "Date", "Odometer (KM)", "Liters", "Rate/L (₹)", "Total Cost (₹)", "Full Tank",
          "Distance Since Prev (KM)", "Tank-to-Tank Mileage (km/L)", "Fuel Cost/KM (₹)",
          "Station", "Payment Mode", "Filled By", "Notes",
        ],
        enriched.map((r) => [
          vLbl(r.vehicle_id), r.date, r.odometer, r.liters, r.rate_per_liter, r.total_cost,
          Number(r.full_tank) === 1 ? "Yes" : "No", r.distance_since_prev, r.mileage_kmpl,
          r.fuel_cost_per_km, r.station, r.payment_mode, r.filled_by, r.notes,
        ])
      );
    } else if (kind === "expenses") {
      const rows = data.expenses
        .filter((e) => (vehicleId === null || Number(e.vehicle_id) === vehicleId) && domain.inDateRange(e.date, start, end))
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      buf = domain.makeCsv(
        ["Vehicle", "Date", "Category", "Amount (₹)", "Odometer (KM)", "Vendor / Payee", "Payment Mode", "Linked Booking", "Notes"],
        rows.map((r) => [
          vLbl(r.vehicle_id), r.date, r.category, r.amount, r.odometer, r.vendor, r.payment_mode,
          r.booking_id != null ? (bookMap.get(Number(r.booking_id))?.booking_code || "") : "",
          r.notes,
        ])
      );
    } else if (kind === "odometer") {
      const tl = domain.buildKmTimelineFromData(data, start, end, vehicleId).events;
      filename = `km-running-${today}.csv`;
      buf = domain.makeCsv(
        ["Vehicle", "Date", "Source", "Purpose", "Start KM", "End KM", "Distance (KM)", "Details", "Driver", "Notes"],
        tl.map((e) => [
          e.vehicle_reg_no || e.vehicle_name || "", e.date, e.source, e.purpose,
          e.start_km, e.end_km, e.distance_km, e.label, e.driver_name, e.notes,
        ])
      );
    } else if (kind === "pnl") {
      const dash = await domain.buildDashboard(store, start, end, vehicleId);
      filename = `monthly-pnl-${today}.csv`;
      buf = domain.makeCsv(
        ["Month", "Revenue Billed (₹)", "Fuel Cost (₹)", "Other Expenses (₹)", "Total Expense (₹)", "Net Profit (₹)", "Trip KM"],
        dash.monthly_series.map((m) => [m.label, m.revenue, m.fuel, m.other_expense, m.total_expense, m.profit, m.km])
      );
    } else if (kind === "loans") {
      const rows = data.loans
        .filter((l) => vehicleId === null || Number(l.vehicle_id) === vehicleId)
        .sort((a, b) => Number(a.id) - Number(b.id));
      filename = `vehicle-loans-${today}.csv`;
      buf = domain.makeCsv(
        [
          "Vehicle", "Lender", "Account No", "Loan Type", "Interest Type", "Annual Rate (%)",
          "Original Principal (₹)", "Outstanding Principal (₹)", "Original Tenure (mo)",
          "EMIs Paid", "Pending EMIs", "Original EMI (₹)", "Current EMI (₹)",
          "Total Principal Paid (₹)", "Total Interest Paid (₹)", "Due Day", "Start Date", "Status", "Notes",
        ],
        rows.map((l) => [
          vLbl(l.vehicle_id), l.lender_name, l.loan_account_no, l.loan_type, l.interest_type, l.interest_rate,
          l.principal_amount, l.outstanding_principal, l.tenure_months,
          l.paid_emis_count, l.remaining_tenure_months, l.original_emi, l.current_emi,
          l.total_principal_paid, l.total_interest_paid, l.emi_due_day, l.start_date, l.status, l.notes,
        ])
      );
    } else {
      return res.status(404).json({ error: "Unknown export type" });
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(buf);
  }));

  // Unknown API route
  app.use("/api", (req, res) => {
    res.status(404).json({ error: `Unknown API endpoint: ${req.originalUrl}` });
  });

  // Static files for local server mode (on Vercel, CDN serves static/ directly)
  app.use(express.static(STATIC_DIR, { maxAge: 0 }));
  app.get("*", (req, res) => {
    res.sendFile(path.join(STATIC_DIR, "index.html"));
  });

  // Central error handler
  app.use((err, req, res, _next) => {
    const status = err && err.status ? err.status : 500;
    const message = status >= 500 ? `Server error: ${err?.message || err}` : (err?.message || "Request error");
    res.status(status).json({ error: message });
  });

  app.locals.store = store;
  app.locals.ensureReady = ensureReady;
  return app;
}

module.exports = { createApp };
