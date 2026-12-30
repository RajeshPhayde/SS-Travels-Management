"use strict";

try {
  require("dotenv").config();
} catch {
  // dotenv optional if env vars are supplied by the shell
}

const { createApp } = require("./lib/app");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";

async function main() {
  const app = createApp();
  await app.locals.ensureReady();
  const store = app.locals.store;
  const userCount = await store.count("users");

  app.listen(PORT, HOST, () => {
    console.log("=".repeat(60));
    console.log("  TravellerLedger — Fleet Business Tracker (Node.js + Express)");
    console.log("=".repeat(60));
    console.log(`  Database : ${store.engine.toUpperCase()} — ${store.location}`);
    console.log(`  Local URL: http://localhost:${PORT}`);
    console.log(`  LAN Host : http://<your-pc-ip>:${PORT} (for phone access)`);
    console.log(`  Security : ${userCount === 0 ? "First-time admin setup required in browser" : "Login enabled (session-protected API)"}`);
    console.log("  Press Ctrl+C to stop.");
    console.log("=".repeat(60));
  });
}

main().catch((err) => {
  console.error("Failed to start TravellerLedger:", err);
  process.exit(1);
});
