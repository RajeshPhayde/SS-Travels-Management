"use strict";

const { createApp } = require("../lib/app");

// Vercel Node.js serverless handler — exports the Express app directly.
const app = createApp();

module.exports = app;
