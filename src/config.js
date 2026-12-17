const path = require("node:path");
const { app } = require("electron");

// ── Constants ──
// Fixed local ports: the frontend build bakes the API address in, so it cannot change per launch.

const HOST = "127.0.0.1";
const PORTS = { frontend: 38600, api: 38601, db: 38602 };
const FRONTEND_URL = `http://${HOST}:${PORTS.frontend}`;
const API_URL = `http://${HOST}:${PORTS.api}/api/v1`;

// ── Paths ──

// development runs keep their own data so they can never touch an installed copy
app.setPath("userData", path.join(app.getPath("appData"), app.isPackaged ? "SmartStock" : "SmartStock-Dev"));

const userData = app.getPath("userData");

const paths = {
  userData,
  dataDir: path.join(userData, "pgdata"),
  mediaDir: path.join(userData, "media"),
  logsDir: path.join(userData, "logs"),
  backupsDir: path.join(userData, "backups"),
  secretsFile: path.join(userData, "secrets.json"),
  pidFile: path.join(userData, "children.json"),
  // packaged: electron-builder copies stage/ to resources/; development: use stage/ directly
  resources: app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "stage"),
};

module.exports = { HOST, PORTS, FRONTEND_URL, API_URL, paths };
