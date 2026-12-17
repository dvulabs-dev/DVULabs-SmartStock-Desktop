const fs = require("node:fs");
const path = require("node:path");
const { paths } = require("./config");

// ── Desktop log ──

function log(message) {
  try {
    fs.mkdirSync(paths.logsDir, { recursive: true });
    fs.appendFileSync(path.join(paths.logsDir, "desktop.log"), `${new Date().toISOString()} ${message}\n`);
  } catch {
    /* logging must never break the app */
  }
}

module.exports = { log };
