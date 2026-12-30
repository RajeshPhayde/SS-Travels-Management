"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable, PassThrough } = require("node:stream");

const { createApp } = require("../lib/app");
const auth = require("../lib/auth");
const { createStore, inferDbName, MongoStore } = require("../lib/store");

/**
 * Invoke an Express app completely in-memory (no TCP socket required).
 */
function invoke(app, method, url, { body = undefined, headers = {}, cookie = "", ip = "127.0.0.1" } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : Buffer.alloc(0);
    const reqHeaders = {
      host: "localhost:8080",
      "x-forwarded-for": ip,
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    };
    if (cookie) reqHeaders.cookie = cookie;
    if (body !== undefined) {
      reqHeaders["content-type"] = reqHeaders["content-type"] || "application/json";
      reqHeaders["content-length"] = String(payload.length);
    }

    const req = new Readable({ read() {} });
    req.method = method.toUpperCase();
    req.url = url;
    req.originalUrl = url;
    req.headers = reqHeaders;
    const sock = new PassThrough();
    sock.remoteAddress = ip;
    req.socket = sock;
    req.connection = sock;
    if (payload.length) req.push(payload);
    req.push(null);

    const respHeaders = {};
    const chunks = [];
    let statusCode = 200;

    const res = {
      statusCode: 200,
      headersSent: false,
      locals: {},
      setHeader(name, value) {
        respHeaders[String(name).toLowerCase()] = value;
      },
      getHeader(name) {
        return respHeaders[String(name).toLowerCase()];
      },
      removeHeader(name) {
        delete respHeaders[String(name).toLowerCase()];
      },
      writeHead(code, hdrs) {
        statusCode = code;
        this.statusCode = code;
        if (hdrs) {
          for (const [k, v] of Object.entries(hdrs)) {
            this.setHeader(k, v);
          }
        }
      },
      write(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return true;
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        statusCode = this.statusCode || statusCode;
        this.headersSent = true;
        const buf = Buffer.concat(chunks);
        const text = buf.toString("utf8");
        let data = text;
        try {
          if ((respHeaders["content-type"] || "").includes("application/json")) {
            data = JSON.parse(text);
          }
        } catch {
          // leave as text
        }
        resolve({ status: statusCode, headers: respHeaders, data, buffer: buf, text });
      },
      on() { return this; },
      once() { return this; },
      emit() { return false; },
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
      else res.end();
    });
  });
}

function cookiePair(headers) {
  const sc = headers["set-cookie"];
  if (!sc) return "";
  const first = Array.isArray(sc) ? sc[0] : sc;
  return String(first).split(";")[0];
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "traveller-js-test-"));
  try {
    auth.resetRateLimits();
    const store = createStore({ mongoUri: "", dataDir: tmpDir });
    const app = createApp({ store, seedIfEmpty: true });
    await app.locals.ensureReady();

    // 1. Auth status before setup + security headers
    let r = await invoke(app, "GET", "/api/auth/status");
    assert.equal(r.status, 200);
    assert.equal(r.data.needs_setup, true);
    assert.equal(r.data.authenticated, false);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["referrer-policy"], "same-origin");
    console.log("[OK] Initial /api/auth/status requires setup + security headers present");

    // 2. Unauthenticated /api/health hides db details
    r = await invoke(app, "GET", "/api/health");
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    assert.equal("db_path" in r.data, false);
    assert.equal("db_engine" in r.data, false);
    console.log("[OK] Unauthenticated /api/health hides db_path/db_engine");

    // 3. All protected routes return 401
    for (const [m, p, b] of [
      ["GET", "/api/dashboard"],
      ["GET", "/api/vehicles"],
      ["GET", "/api/bookings"],
      ["GET", "/api/fuelings"],
      ["GET", "/api/expenses"],
      ["GET", "/api/odometer-logs"],
      ["GET", "/api/km-timeline"],
      ["GET", "/api/backup"],
      ["GET", "/api/export/bookings.csv"],
      ["POST", "/api/bookings", { customer_name: "Evil" }],
      ["POST", "/api/clear-data", {}],
      ["PUT", "/api/vehicle", { name: "Hacked" }],
      ["DELETE", "/api/bookings/1"],
    ]) {
      const res = await invoke(app, m, p, { body: b });
      assert.equal(res.status, 401, `Expected 401 for ${m} ${p}, got ${res.status}`);
    }
    console.log("[OK] All protected GET/POST/PUT/DELETE routes return 401 unauthenticated");

    // 4. Cross-origin POST blocked (403)
    r = await invoke(app, "POST", "/api/auth/setup", {
      body: { username: "admin", password: "StrongPassword1" },
      headers: { origin: "https://evil.example" },
    });
    assert.equal(r.status, 403);
    console.log("[OK] Cross-origin POST blocked (403)");

    // 5. Setup rejects weak password, then succeeds with HttpOnly SameSite=Lax cookie
    r = await invoke(app, "POST", "/api/auth/setup", { body: { username: "admin", password: "short" } });
    assert.equal(r.status, 400);

    r = await invoke(app, "POST", "/api/auth/setup", {
      body: { username: "AdminUser", display_name: "Rajesh", password: "MyPassword123", confirm_password: "MyPassword123" },
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.user.username, "adminuser");
    const sc = String(r.headers["set-cookie"]);
    assert.ok(sc.includes("HttpOnly") && sc.includes("SameSite=Lax"));
    const cookie1 = cookiePair(r.headers);

    // Repeat setup blocked (409)
    r = await invoke(app, "POST", "/api/auth/setup", { body: { username: "other", password: "OtherPassword123" } });
    assert.equal(r.status, 409);
    console.log("[OK] First-time setup works, cookie is HttpOnly SameSite=Lax, repeat blocked (409)");

    // 6. Multi-session tracking, logout-all, password change, logout, rate limit
    r = await invoke(app, "POST", "/api/auth/login", {
      body: { username: "adminuser", password: "MyPassword123", remember: false },
      ip: "10.0.0.2",
    });
    assert.equal(r.status, 200);
    const cookie2 = cookiePair(r.headers);
    r = await invoke(app, "GET", "/api/auth/status", { cookie: cookie1 });
    assert.equal(r.data.active_sessions, 2);

    r = await invoke(app, "POST", "/api/auth/logout-all", { body: {}, cookie: cookie1 });
    assert.equal(r.status, 200);
    assert.equal(r.data.active_sessions, 1);
    assert.equal((await invoke(app, "GET", "/api/dashboard", { cookie: cookie2 })).status, 401);
    assert.equal((await invoke(app, "GET", "/api/dashboard", { cookie: cookie1 })).status, 200);

    r = await invoke(app, "POST", "/api/auth/change-password", {
      body: { current_password: "MyPassword123", new_password: "NewPassword456", confirm_password: "NewPassword456" },
      cookie: cookie1,
    });
    assert.equal(r.status, 200);
    const cookie3 = cookiePair(r.headers);
    assert.equal((await invoke(app, "GET", "/api/dashboard", { cookie: cookie1 })).status, 401);
    assert.equal((await invoke(app, "GET", "/api/dashboard", { cookie: cookie3 })).status, 200);

    // Rate limit test on IP 10.0.0.9
    for (let i = 0; i < 4; i++) {
      const bad = await invoke(app, "POST", "/api/auth/login", {
        body: { username: "adminuser", password: `bad-${i}` },
        ip: "10.0.0.9",
      });
      assert.equal(bad.status, 401);
    }
    const locked = await invoke(app, "POST", "/api/auth/login", {
      body: { username: "adminuser", password: "bad-5" },
      ip: "10.0.0.9",
    });
    assert.equal(locked.status, 429);

    // Logout clears session
    r = await invoke(app, "POST", "/api/auth/logout", { body: {}, cookie: cookie3 });
    assert.equal(r.status, 200);
    assert.ok(String(r.headers["set-cookie"]).includes("Max-Age=0"));
    assert.equal((await invoke(app, "GET", "/api/dashboard", { cookie: cookie3 })).status, 401);

    // Re-login with new password on clean IP
    r = await invoke(app, "POST", "/api/auth/login", {
      body: { username: "adminuser", password: "NewPassword456", remember: true },
      ip: "10.0.0.10",
    });
    assert.equal(r.status, 200);
    const cookie = cookiePair(r.headers);
    console.log("[OK] Multi-session, logout-all, password rotation, rate limit (429), and login passed");

    // 7. Authenticated /api/health reveals json engine
    r = await invoke(app, "GET", "/api/health", { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.data.db_engine, "json");

    // 8. Multi-vehicle fleet tests
    r = await invoke(app, "DELETE", "/api/vehicles/1", { cookie });
    assert.equal(r.status, 400);

    r = await invoke(app, "POST", "/api/vehicles", {
      cookie,
      body: {
        name: "Innova Crysta",
        model: "Toyota Innova Crysta 7-Seater",
        reg_no: "mh 12 in 9012",
        seating_capacity: 7,
        opening_odometer: 2000,
        status: "Active",
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.reg_no, "MH 12 IN 9012");
    const v2Id = r.data.id;

    // Delete unused vehicle
    const spare = await invoke(app, "POST", "/api/vehicles", { cookie, body: { name: "Spare Tempo" } });
    assert.equal(spare.status, 201);
    assert.equal((await invoke(app, "DELETE", `/api/vehicles/${spare.data.id}`, { cookie })).status, 200);

    // Add booking + 2 full-tank fuelings + expense on v2
    r = await invoke(app, "POST", "/api/bookings", {
      cookie,
      body: {
        vehicle_id: v2Id,
        trip_start_date: "2026-12-20",
        customer_name: "JS Fleet Client",
        pickup_location: "Pune",
        drop_location: "Mumbai",
        start_km: 2000,
        end_km: 2300,
        base_fare: 6000,
        advance_paid: 6000,
        status: "Completed",
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.vehicle_id, v2Id);

    await invoke(app, "POST", "/api/fuelings", {
      cookie,
      body: { vehicle_id: v2Id, date: "2026-12-19", odometer: 2000, liters: 40, rate_per_liter: 90, full_tank: 1 },
    });
    const f2 = await invoke(app, "POST", "/api/fuelings", {
      cookie,
      body: { vehicle_id: v2Id, date: "2026-12-21", odometer: 2300, liters: 25, rate_per_liter: 90, full_tank: 1 },
    });
    assert.equal(f2.status, 201);
    assert.equal(f2.data.mileage_kmpl, 12);

    await invoke(app, "POST", "/api/expenses", {
      cookie,
      body: { vehicle_id: v2Id, date: "2026-12-20", category: "Toll & FASTag", amount: 500 },
    });

    // Cannot delete v2 while records linked
    r = await invoke(app, "DELETE", `/api/vehicles/${v2Id}`, { cookie });
    assert.equal(r.status, 400);

    // Filtered dashboard & fleet breakdown
    const dv2 = await invoke(app, "GET", `/api/dashboard?vehicle_id=${v2Id}`, { cookie });
    assert.equal(dv2.status, 200);
    assert.equal(dv2.data.kpis.revenue_billed, 6000);
    assert.equal(dv2.data.kpis.avg_mileage, 12);
    assert.equal(dv2.data.km_summary.is_fleet, false);

    const dAll = await invoke(app, "GET", "/api/dashboard", { cookie });
    assert.equal(dAll.status, 200);
    assert.equal(dAll.data.km_summary.is_fleet, true);
    assert.equal(dAll.data.vehicle_breakdown.length, 2);

    // CSV export includes UTF-8 BOM & Vehicle column
    const csv = await invoke(app, "GET", `/api/export/bookings.csv?vehicle_id=${v2Id}`, { cookie });
    assert.equal(csv.status, 200);
    assert.ok(csv.text.startsWith("\uFEFFVehicle,"));
    assert.ok(csv.text.includes("MH 12 IN 9012"));
    console.log("[OK] Fleet CRUD, isolated mileage (12 km/L), dashboard breakdown, and CSV export passed");

    // 9. Backup excludes users/sessions; clear & restore preserves all vehicles + counters
    const bkp = await invoke(app, "GET", "/api/backup", { cookie });
    assert.equal(bkp.status, 200);
    assert.equal(bkp.data.vehicles.length, 2);
    assert.equal("users" in bkp.data, false);
    assert.equal("sessions" in bkp.data, false);

    assert.equal((await invoke(app, "POST", "/api/clear-data", { cookie, body: {} })).status, 200);
    assert.equal((await invoke(app, "POST", "/api/restore", { cookie, body: bkp.data })).status, 200);

    const afterBookings = await invoke(app, "GET", `/api/bookings?vehicle_id=${v2Id}`, { cookie });
    assert.equal(afterBookings.data.length, 1);
    assert.equal(afterBookings.data[0].customer_name, "JS Fleet Client");

    // Next inserted booking should get a fresh unique ID (no collision)
    const nextB = await invoke(app, "POST", "/api/bookings", {
      cookie,
      body: { vehicle_id: v2Id, customer_name: "Post Restore Client", base_fare: 1000 },
    });
    assert.equal(nextB.status, 201);
    assert.ok(nextB.data.id > afterBookings.data[0].id);
    console.log("[OK] Backup/restore preserved all vehicles, links, and auto-increment counters");

    // 10. Vehicle Loans & EMIs tests (Fixed/Floating, pending EMIs, lump-sum part-payment reduces EMI, undo, CSV, backup)
    r = await invoke(app, "POST", "/api/loans", {
      cookie,
      body: {
        vehicle_id: v2Id,
        lender_name: "Axis Bank",
        loan_account_no: "AUTO-9012",
        loan_type: "Commercial Vehicle Loan",
        interest_type: "Floating",
        principal_amount: 1000000,
        interest_rate: 10.0,
        tenure_months: 60,
        emi_due_day: 10,
        start_date: "2026-11-10",
      },
    });
    assert.equal(r.status, 201);
    const loanId = r.data.id;
    const initialEmi = r.data.current_emi;
    assert.ok(initialEmi > 21000 && initialEmi < 21500, `Expected EMI ~21247, got ${initialEmi}`);
    assert.equal(r.data.remaining_tenure_months, 60);
    assert.equal(r.data.interest_type, "Floating");

    // Pay 1st EMI (with auto-expense logging)
    const expCountBefore = (await invoke(app, "GET", `/api/expenses?vehicle_id=${v2Id}`, { cookie })).data.length;
    const emiPay = await invoke(app, "POST", `/api/loans/${loanId}/pay-emi`, {
      cookie,
      body: { date: "2026-11-10", payment_mode: "Auto-Debit / NACH", log_expense: 1 },
    });
    assert.equal(emiPay.status, 201);
    assert.equal(emiPay.data.loan.paid_emis_count, 1);
    assert.equal(emiPay.data.loan.remaining_tenure_months, 59);
    assert.ok(emiPay.data.loan.outstanding_principal < 1000000);
    const expCountAfter = (await invoke(app, "GET", `/api/expenses?vehicle_id=${v2Id}`, { cookie })).data.length;
    assert.equal(expCountAfter, expCountBefore + 1);

    // Lump-sum part-payment in middle of loan -> REDUCE EMI (keeps 59 months, lowers EMI!)
    const emiBeforePartPay = emiPay.data.loan.current_emi;
    const pp = await invoke(app, "POST", `/api/loans/${loanId}/part-payment`, {
      cookie,
      body: { date: "2026-11-25", amount: 200000, strategy: "reduce_emi", log_expense: 1 },
    });
    assert.equal(pp.status, 201);
    assert.equal(pp.data.loan.remaining_tenure_months, 59, "Tenure should remain 59 months when strategy=reduce_emi");
    assert.ok(pp.data.loan.current_emi < emiBeforePartPay - 3000, `Expected reduced EMI, got ${pp.data.loan.current_emi} vs ${emiBeforePartPay}`);
    assert.ok(pp.data.preview.interest_saved > 0);
    const reducedEmi = pp.data.loan.current_emi;

    // Floating rate change -> recalculates EMI upward
    const rc = await invoke(app, "POST", `/api/loans/${loanId}/update-rate`, {
      cookie,
      body: { date: "2026-12-01", new_rate: 11.0, notes: "Repo hike" },
    });
    assert.equal(rc.status, 201);
    assert.equal(rc.data.loan.interest_rate, 11.0);
    assert.ok(rc.data.loan.current_emi > reducedEmi, "Higher floating rate should increase EMI");

    // Pending schedule endpoint returns remaining 59 EMIs
    const detail = await invoke(app, "GET", `/api/loans/${loanId}`, { cookie });
    assert.equal(detail.status, 200);
    assert.equal(detail.data.pending_schedule.length, 59);
    assert.equal(detail.data.payments.length, 3);

    // Undo the rate change -> deterministically reverts rate & EMI!
    const undo = await invoke(app, "DELETE", `/api/loans/${loanId}/payments/${rc.data.payment.id}`, { cookie });
    assert.equal(undo.status, 200);
    assert.equal(undo.data.loan.interest_rate, 10.0);
    assert.equal(undo.data.loan.current_emi, reducedEmi);

    // Loans CSV export works
    const loansCsv = await invoke(app, "GET", `/api/export/loans.csv?vehicle_id=${v2Id}`, { cookie });
    assert.equal(loansCsv.status, 200);
    assert.ok(loansCsv.text.startsWith("\uFEFFVehicle,Lender,"));
    assert.ok(loansCsv.text.includes("Axis Bank") && loansCsv.text.includes("Floating"));

    // Dashboard includes loan_summary & vehicle fleet shows active loan EMI
    const dashAfterLoan = await invoke(app, "GET", `/api/dashboard?vehicle_id=${v2Id}`, { cookie });
    assert.equal(dashAfterLoan.data.loan_summary.active_loans, 1);
    assert.equal(dashAfterLoan.data.loan_summary.total_pending_emis, 59);
    const v2Info = (await invoke(app, "GET", `/api/vehicles/${v2Id}`, { cookie })).data;
    assert.equal(v2Info.active_loan_emi, reducedEmi);

    // Backup/restore preserves loans & loan_payments
    const bkp2 = await invoke(app, "GET", "/api/backup", { cookie });
    assert.ok(bkp2.data.loans.length >= 2 && bkp2.data.loan_payments.length >= 2);
    assert.equal((await invoke(app, "POST", "/api/clear-data", { cookie, body: {} })).status, 200);
    assert.equal((await invoke(app, "POST", "/api/restore", { cookie, body: bkp2.data })).status, 200);
    const restoredLoan = await invoke(app, "GET", `/api/loans/${loanId}`, { cookie });
    assert.equal(restoredLoan.status, 200);
    assert.equal(restoredLoan.data.loan.current_emi, reducedEmi);
    assert.equal(restoredLoan.data.loan.remaining_tenure_months, 59);

    // Auth guard blocks unauthenticated loan routes
    assert.equal((await invoke(app, "GET", "/api/loans")).status, 401);
    assert.equal((await invoke(app, "POST", "/api/loans", { body: { lender_name: "Evil" } })).status, 401);
    console.log("[OK] Vehicle Loans, Fixed/Floating rates, pending EMIs, part-payment EMI reduction, undo, CSV, and backup passed");

    // 11. MongoDB helper & Vercel missing-MONGODB_URI guard
    assert.equal(inferDbName("mongodb+srv://u:p@cluster.mongodb.net/my_fleet?retryWrites=true"), "my_fleet");
    assert.equal(inferDbName("mongodb+srv://u:p@cluster.mongodb.net/"), "traveller_ledger");
    const ms = new MongoStore("mongodb+srv://u:p@cluster.mongodb.net/my_fleet");
    assert.equal(ms.engine, "mongodb");
    assert.equal(ms.dbName, "my_fleet");

    const prevVercel = process.env.VERCEL;
    const prevMongo = process.env.MONGODB_URI;
    process.env.VERCEL = "1";
    delete process.env.MONGODB_URI;
    try {
      const vercelApp = require("../api/index.js");
      assert.equal(typeof vercelApp, "function");
      const guard = await invoke(vercelApp, "GET", "/api/auth/status");
      assert.equal(guard.status, 503);
      assert.ok(guard.data.error.includes("MONGODB_URI"));
      console.log("[OK] MongoStore helpers & Vercel api/index.js missing-MONGODB_URI 503 guard passed");
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    }

    console.log("\nALL NODE.JS + EXPRESS + FLEET + AUTH TESTS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
