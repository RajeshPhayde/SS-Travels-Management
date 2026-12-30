"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { MongoClient } = require("mongodb");

const NUMERIC_COLLECTIONS = [
  "vehicles",
  "bookings",
  "fuelings",
  "expenses",
  "odometer_logs",
  "loans",
  "loan_payments",
  "users",
];

function getMongoUri() {
  return String(process.env.MONGODB_URI || process.env.MONGO_URL || "").trim();
}

function inferDbName(uri) {
  if (process.env.MONGODB_DB && process.env.MONGODB_DB.trim()) {
    return process.env.MONGODB_DB.trim();
  }
  try {
    const parsed = new URL(uri);
    const dbPart = parsed.pathname.replace(/^\//, "").trim();
    if (dbPart) return dbPart;
  } catch {
    // ignore malformed URL; default below
  }
  return "traveller_ledger";
}

function stripMongoId(doc) {
  if (!doc) return null;
  const copy = { ...doc };
  delete copy._id;
  return copy;
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function emptyJsonState() {
  return {
    counters: {
      vehicles: 0,
      bookings: 0,
      fuelings: 0,
      expenses: 0,
      odometer_logs: 0,
      loans: 0,
      loan_payments: 0,
      users: 0,
    },
    app_meta: {},
    vehicles: [],
    bookings: [],
    fuelings: [],
    expenses: [],
    odometer_logs: [],
    loans: [],
    loan_payments: [],
    users: [],
    sessions: [],
  };
}

/**
 * Local atomic JSON file store — zero-setup fallback when MONGODB_URI is unset.
 */
class JsonStore {
  constructor(filePath) {
    this.engine = "json";
    this.filePath = filePath;
    this.location = filePath;
    this._state = null;
    this._queue = Promise.resolve();
  }

  _ensureLoaded() {
    if (this._state) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(this.filePath)) {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = raw.trim() ? JSON.parse(raw) : emptyJsonState();
      this._state = { ...emptyJsonState(), ...parsed };
      this._state.counters = { ...emptyJsonState().counters, ...(parsed.counters || {}) };
      for (const col of [...NUMERIC_COLLECTIONS, "sessions"]) {
        if (!Array.isArray(this._state[col])) this._state[col] = [];
      }
      if (!this._state.app_meta || typeof this._state.app_meta !== "object") {
        this._state.app_meta = {};
      }
    } else {
      this._state = emptyJsonState();
      this._persistSync();
    }
  }

  _persistSync() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this._state, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  _withLock(fn) {
    const run = this._queue.then(async () => {
      this._ensureLoaded();
      return fn(this._state);
    });
    this._queue = run.catch(() => {});
    return run;
  }

  async connect() {
    this._ensureLoaded();
  }

  async getMeta(key) {
    return this._withLock((s) => (key in s.app_meta ? s.app_meta[key] : null));
  }

  async setMeta(key, value) {
    return this._withLock((s) => {
      s.app_meta[key] = String(value);
      this._persistSync();
    });
  }

  async getAll(col) {
    return this._withLock((s) => s[col].map((d) => ({ ...d })));
  }

  async getById(col, id) {
    const numId = Number(id);
    return this._withLock((s) => {
      const found = s[col].find((d) => Number(d.id) === numId);
      return found ? { ...found } : null;
    });
  }

  async findOne(col, predicateObj) {
    const entries = Object.entries(predicateObj || {});
    return this._withLock((s) => {
      const found = s[col].find((d) => entries.every(([k, v]) => d[k] === v));
      return found ? { ...found } : null;
    });
  }

  async count(col, predicateObj = null) {
    const entries = predicateObj ? Object.entries(predicateObj) : null;
    return this._withLock((s) => {
      if (!entries || !entries.length) return s[col].length;
      return s[col].filter((d) => entries.every(([k, v]) => d[k] === v)).length;
    });
  }

  async insertOne(col, doc) {
    return this._withLock((s) => {
      let id = doc.id != null ? Number(doc.id) : null;
      if (!id || Number.isNaN(id)) {
        s.counters[col] = (Number(s.counters[col]) || 0) + 1;
        id = s.counters[col];
      } else if (id > (Number(s.counters[col]) || 0)) {
        s.counters[col] = id;
      }
      const ts = nowIso();
      const record = {
        ...doc,
        id,
        created_at: doc.created_at || ts,
        updated_at: doc.updated_at || ts,
      };
      s[col].push(record);
      this._persistSync();
      return { ...record };
    });
  }

  async updateById(col, id, patch) {
    const numId = Number(id);
    return this._withLock((s) => {
      const idx = s[col].findIndex((d) => Number(d.id) === numId);
      if (idx === -1) return null;
      const updated = {
        ...s[col][idx],
        ...patch,
        id: numId,
        updated_at: nowIso(),
      };
      s[col][idx] = updated;
      this._persistSync();
      return { ...updated };
    });
  }

  async updateMany(col, predicateObj, patch) {
    const entries = Object.entries(predicateObj || {});
    return this._withLock((s) => {
      let changed = 0;
      const ts = nowIso();
      for (let i = 0; i < s[col].length; i++) {
        if (entries.every(([k, v]) => s[col][i][k] === v)) {
          s[col][i] = { ...s[col][i], ...patch, updated_at: ts };
          changed++;
        }
      }
      if (changed > 0) this._persistSync();
      return changed;
    });
  }

  async deleteById(col, id) {
    const numId = Number(id);
    return this._withLock((s) => {
      const before = s[col].length;
      s[col] = s[col].filter((d) => Number(d.id) !== numId);
      if (s[col].length !== before) {
        this._persistSync();
        return true;
      }
      return false;
    });
  }

  async clearCollection(col) {
    return this._withLock((s) => {
      s[col] = [];
      this._persistSync();
    });
  }

  async replaceCollection(col, docs) {
    return this._withLock((s) => {
      s[col] = docs.map((d) => ({ ...d }));
      let maxId = 0;
      for (const d of docs) {
        const n = Number(d.id) || 0;
        if (n > maxId) maxId = n;
      }
      if (NUMERIC_COLLECTIONS.includes(col)) s.counters[col] = maxId;
      this._persistSync();
    });
  }

  async syncCounters() {
    return this._withLock((s) => {
      for (const col of NUMERIC_COLLECTIONS) {
        let maxId = 0;
        for (const d of s[col]) {
          const n = Number(d.id) || 0;
          if (n > maxId) maxId = n;
        }
        s.counters[col] = maxId;
      }
      this._persistSync();
    });
  }

  // Sessions
  async insertSession(sess) {
    return this._withLock((s) => {
      s.sessions.push({ ...sess });
      this._persistSync();
      return { ...sess };
    });
  }

  async getSessionByHash(tokenHash) {
    return this._withLock((s) => {
      const found = s.sessions.find((x) => x.token_hash === tokenHash);
      return found ? { ...found } : null;
    });
  }

  async touchSession(tokenHash, lastSeenIso) {
    return this._withLock((s) => {
      const found = s.sessions.find((x) => x.token_hash === tokenHash);
      if (found) {
        found.last_seen_at = lastSeenIso;
        this._persistSync();
      }
    });
  }

  async deleteSession(tokenHash) {
    return this._withLock((s) => {
      const before = s.sessions.length;
      s.sessions = s.sessions.filter((x) => x.token_hash !== tokenHash);
      if (s.sessions.length !== before) this._persistSync();
    });
  }

  async deleteSessionsByUser(userId, exceptTokenHash = null) {
    const uid = Number(userId);
    return this._withLock((s) => {
      const before = s.sessions.length;
      s.sessions = s.sessions.filter(
        (x) => Number(x.user_id) !== uid || (exceptTokenHash && x.token_hash === exceptTokenHash)
      );
      if (s.sessions.length !== before) this._persistSync();
    });
  }

  async countActiveSessions(userId, nowUtcIso) {
    const uid = Number(userId);
    return this._withLock(
      (s) => s.sessions.filter((x) => Number(x.user_id) === uid && x.expires_at > nowUtcIso).length
    );
  }

  async pruneExpiredSessions() {
    const now = nowIso();
    return this._withLock((s) => {
      const before = s.sessions.length;
      s.sessions = s.sessions.filter((x) => x.expires_at > now);
      if (s.sessions.length !== before) this._persistSync();
    });
  }
}

/**
 * MongoDB Atlas store with global connection caching for Vercel serverless.
 */
class MongoStore {
  constructor(uri, dbName) {
    this.engine = "mongodb";
    this.uri = uri;
    this.dbName = dbName || inferDbName(uri);
    this.location = `MongoDB Atlas (${this.dbName})`;
    this._db = null;
    this._indexesReady = false;
  }

  async connect() {
    if (!this._db) {
      if (!globalThis.__travellerMongoPromise) {
        const client = new MongoClient(this.uri, {
          maxPoolSize: 10,
          serverSelectionTimeoutMS: 8000,
        });
        globalThis.__travellerMongoPromise = client.connect().catch((err) => {
          globalThis.__travellerMongoPromise = null;
          throw err;
        });
      }
      const client = await globalThis.__travellerMongoPromise;
      this._db = client.db(this.dbName);
    }
    if (!this._indexesReady) {
      await Promise.all([
        this._db.collection("users").createIndex({ username: 1 }, { unique: true }),
        this._db.collection("sessions").createIndex({ token_hash: 1 }, { unique: true }),
        this._db.collection("sessions").createIndex({ user_id: 1 }),
        this._db.collection("sessions").createIndex({ expires_at: 1 }),
        this._db.collection("vehicles").createIndex({ id: 1 }, { unique: true }),
        this._db.collection("bookings").createIndex({ id: 1 }, { unique: true }),
        this._db.collection("bookings").createIndex({ vehicle_id: 1, trip_start_date: -1 }),
        this._db.collection("fuelings").createIndex({ id: 1 }, { unique: true }),
        this._db.collection("fuelings").createIndex({ vehicle_id: 1, odometer: 1 }),
        this._db.collection("expenses").createIndex({ id: 1 }, { unique: true }),
        this._db.collection("expenses").createIndex({ vehicle_id: 1, date: -1 }),
        this._db.collection("odometer_logs").createIndex({ id: 1 }, { unique: true }),
        this._db.collection("odometer_logs").createIndex({ vehicle_id: 1, date: -1 }),
        this._db.collection("loans").createIndex({ id: 1 }, { unique: true }),
        this._db.collection("loans").createIndex({ vehicle_id: 1 }),
        this._db.collection("loan_payments").createIndex({ id: 1 }, { unique: true }),
        this._db.collection("loan_payments").createIndex({ loan_id: 1, date: 1 }),
      ]);
      this._indexesReady = true;
    }
  }

  async _nextId(col) {
    const res = await this._db.collection("counters").findOneAndUpdate(
      { _id: col },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: "after" }
    );
    return Number(res.seq);
  }

  async getMeta(key) {
    const doc = await this._db.collection("app_meta").findOne({ _id: key });
    return doc ? doc.value : null;
  }

  async setMeta(key, value) {
    await this._db.collection("app_meta").updateOne(
      { _id: key },
      { $set: { value: String(value) } },
      { upsert: true }
    );
  }

  async getAll(col) {
    const docs = await this._db.collection(col).find({}).toArray();
    return docs.map(stripMongoId);
  }

  async getById(col, id) {
    const doc = await this._db.collection(col).findOne({ id: Number(id) });
    return stripMongoId(doc);
  }

  async findOne(col, predicateObj) {
    const doc = await this._db.collection(col).findOne(predicateObj || {});
    return stripMongoId(doc);
  }

  async count(col, predicateObj = null) {
    return this._db.collection(col).countDocuments(predicateObj || {});
  }

  async insertOne(col, doc) {
    let id = doc.id != null ? Number(doc.id) : null;
    if (!id || Number.isNaN(id)) {
      id = await this._nextId(col);
    } else {
      await this._db.collection("counters").updateOne(
        { _id: col },
        { $max: { seq: id } },
        { upsert: true }
      );
    }
    const ts = nowIso();
    const record = {
      ...doc,
      id,
      created_at: doc.created_at || ts,
      updated_at: doc.updated_at || ts,
    };
    await this._db.collection(col).insertOne({ ...record });
    return record;
  }

  async updateById(col, id, patch) {
    const numId = Number(id);
    const cleanPatch = { ...patch, updated_at: nowIso() };
    delete cleanPatch.id;
    delete cleanPatch._id;
    const res = await this._db.collection(col).findOneAndUpdate(
      { id: numId },
      { $set: cleanPatch },
      { returnDocument: "after" }
    );
    return stripMongoId(res);
  }

  async updateMany(col, predicateObj, patch) {
    const cleanPatch = { ...patch, updated_at: nowIso() };
    delete cleanPatch._id;
    const res = await this._db.collection(col).updateMany(predicateObj || {}, { $set: cleanPatch });
    return res.modifiedCount || 0;
  }

  async deleteById(col, id) {
    const res = await this._db.collection(col).deleteOne({ id: Number(id) });
    return res.deletedCount > 0;
  }

  async clearCollection(col) {
    await this._db.collection(col).deleteMany({});
  }

  async replaceCollection(col, docs) {
    const collection = this._db.collection(col);
    await collection.deleteMany({});
    if (docs.length > 0) {
      await collection.insertMany(docs.map((d) => {
        const c = { ...d };
        delete c._id;
        return c;
      }));
    }
    if (NUMERIC_COLLECTIONS.includes(col)) {
      let maxId = 0;
      for (const d of docs) {
        const n = Number(d.id) || 0;
        if (n > maxId) maxId = n;
      }
      await this._db.collection("counters").updateOne(
        { _id: col },
        { $set: { seq: maxId } },
        { upsert: true }
      );
    }
  }

  async syncCounters() {
    for (const col of NUMERIC_COLLECTIONS) {
      const top = await this._db.collection(col).find({}).sort({ id: -1 }).limit(1).toArray();
      const maxId = top.length ? Number(top[0].id) || 0 : 0;
      await this._db.collection("counters").updateOne(
        { _id: col },
        { $set: { seq: maxId } },
        { upsert: true }
      );
    }
  }

  async insertSession(sess) {
    await this._db.collection("sessions").insertOne({ ...sess });
    return { ...sess };
  }

  async getSessionByHash(tokenHash) {
    return stripMongoId(await this._db.collection("sessions").findOne({ token_hash: tokenHash }));
  }

  async touchSession(tokenHash, lastSeenIso) {
    await this._db.collection("sessions").updateOne(
      { token_hash: tokenHash },
      { $set: { last_seen_at: lastSeenIso } }
    );
  }

  async deleteSession(tokenHash) {
    await this._db.collection("sessions").deleteOne({ token_hash: tokenHash });
  }

  async deleteSessionsByUser(userId, exceptTokenHash = null) {
    const filter = { user_id: Number(userId) };
    if (exceptTokenHash) filter.token_hash = { $ne: exceptTokenHash };
    await this._db.collection("sessions").deleteMany(filter);
  }

  async countActiveSessions(userId, nowUtcIso) {
    return this._db.collection("sessions").countDocuments({
      user_id: Number(userId),
      expires_at: { $gt: nowUtcIso },
    });
  }

  async pruneExpiredSessions() {
    await this._db.collection("sessions").deleteMany({ expires_at: { $lte: nowIso() } });
  }
}

function createStore(options = {}) {
  const mongoUri = options.mongoUri !== undefined ? options.mongoUri : getMongoUri();
  if (mongoUri) {
    return new MongoStore(mongoUri, options.dbName);
  }
  const dataDir = options.dataDir || path.join(__dirname, "..", "data");
  const jsonFile = options.jsonFile || path.join(dataDir, "store.json");
  return new JsonStore(jsonFile);
}

module.exports = {
  getMongoUri,
  inferDbName,
  JsonStore,
  MongoStore,
  createStore,
  NUMERIC_COLLECTIONS,
};
