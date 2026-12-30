"use strict";

const crypto = require("node:crypto");

const SESSION_COOKIE_NAME = "traveller_session";
const SESSION_TTL_DAYS = 7;
const SESSION_REMEMBER_DAYS = 30;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_LOCKOUT_MS = 5 * 60 * 1000;

const failedLogins = new Map();
const lockedUntil = new Map();

function utcNowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const dklen = 32;
  const derived = crypto.scryptSync(String(password), salt, dklen, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  try {
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], "hex");
    const expected = Buffer.from(parts[5], "hex");
    if (!salt.length || !expected.length) return false;
    const derived = crypto.scryptSync(String(password), salt, expected.length, { N, r, p });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token), "utf8").digest("hex");
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function validateUsername(raw) {
  const s = String(raw ?? "").trim();
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(s)) {
    const err = new Error("Username must be 3–40 characters (letters, numbers, dot, underscore, or hyphen).");
    err.status = 400;
    throw err;
  }
  return s.toLowerCase();
}

function validatePassword(raw) {
  const s = String(raw ?? "");
  if (s.length < MIN_PASSWORD_LENGTH) {
    const err = new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    err.status = 400;
    throw err;
  }
  if (s.length > MAX_PASSWORD_LENGTH) {
    const err = new Error(`Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`);
    err.status = 400;
    throw err;
  }
  return s;
}

function rateKey(ip, username) {
  return `${ip}:${String(username || "").toLowerCase()}`;
}

function checkLoginRateLimit(ip, username) {
  const now = Date.now();
  for (const key of [ip, rateKey(ip, username)]) {
    const until = lockedUntil.get(key) || 0;
    if (until > now) {
      return Math.max(1, Math.ceil((until - now) / 1000));
    }
    if (until) lockedUntil.delete(key);
  }
  return 0;
}

function recordFailedLogin(ip, username) {
  const now = Date.now();
  const cutoff = now - LOGIN_WINDOW_MS;
  let maxLockSec = 0;
  for (const [key, limit] of [
    [rateKey(ip, username), LOGIN_MAX_ATTEMPTS],
    [ip, LOGIN_MAX_ATTEMPTS * 3],
  ]) {
    const attempts = (failedLogins.get(key) || []).filter((t) => t >= cutoff);
    attempts.push(now);
    failedLogins.set(key, attempts);
    if (attempts.length >= limit) {
      lockedUntil.set(key, now + LOGIN_LOCKOUT_MS);
      failedLogins.delete(key);
      maxLockSec = Math.max(maxLockSec, Math.floor(LOGIN_LOCKOUT_MS / 1000));
    }
  }
  return maxLockSec;
}

function clearFailedLogins(ip, username) {
  const k = rateKey(ip, username);
  failedLogins.delete(k);
  lockedUntil.delete(k);
}

function resetRateLimits() {
  failedLogins.clear();
  lockedUntil.clear();
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return out;
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const name = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (name) out[name] = decodeURIComponent(val);
  }
  return out;
}

function getSessionToken(req) {
  const cookies = parseCookies(req.headers.cookie || "");
  return cookies[SESSION_COOKIE_NAME] || null;
}

function isHttpsRequest(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https" || Boolean(req.secure);
}

function buildSessionCookie(req, token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isHttpsRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

function clearSessionCookie(req) {
  return buildSessionCookie(req, "", 0);
}

function getClientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || req.socket?.remoteAddress || "unknown";
}

function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name || u.username,
    role: u.role || "admin",
  };
}

async function createSession(store, userId, userAgent = "", remember = false) {
  await store.pruneExpiredSessions();
  const token = generateSessionToken();
  const ttlDays = remember ? SESSION_REMEMBER_DAYS : SESSION_TTL_DAYS;
  const maxAge = ttlDays * 24 * 3600;
  const now = Date.now();
  const expiresIso = new Date(now + maxAge * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  await store.insertSession({
    token_hash: hashToken(token),
    user_id: Number(userId),
    user_agent: String(userAgent || "").slice(0, 240),
    created_at: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z"),
    last_seen_at: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z"),
    expires_at: expiresIso,
  });
  return { token, maxAge };
}

async function getSessionUser(store, token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const sess = await store.getSessionByHash(tokenHash);
  if (!sess) return null;
  if (sess.expires_at <= utcNowIso()) {
    await store.deleteSession(tokenHash);
    return null;
  }
  const user = await store.getById("users", sess.user_id);
  if (!user) return null;
  await store.touchSession(tokenHash, utcNowIso());
  return user;
}

module.exports = {
  SESSION_COOKIE_NAME,
  MIN_PASSWORD_LENGTH,
  utcNowIso,
  hashPassword,
  verifyPassword,
  hashToken,
  validateUsername,
  validatePassword,
  checkLoginRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  resetRateLimits,
  getSessionToken,
  buildSessionCookie,
  clearSessionCookie,
  getClientIp,
  sanitizeUser,
  createSession,
  getSessionUser,
};
