const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const { spawn, execFile } = require("node:child_process");
const { HOST, PORTS, FRONTEND_URL, paths } = require("./config");

// ── State ──

const children = new Map();

// ── Helpers ──

function isFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, HOST, () => probe.close(() => resolve(true)));
  });
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === "win32") execFile("taskkill", ["/PID", String(pid), "/T", "/F"], () => resolve());
    else {
      try {
        process.kill(pid);
      } catch {
        /* already gone */
      }
      resolve();
    }
  });
}

function imageName(pid) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve("");
    execFile("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], (_e, out) => resolve(String(out || "")));
  });
}

function savePids() {
  fs.writeFileSync(paths.pidFile, JSON.stringify([...children.values()].map((c) => c.pid)));
}

// Children left behind by a crash would hold our ports: stop them before starting.
async function reapStale() {
  let pids = [];
  try {
    pids = JSON.parse(fs.readFileSync(paths.pidFile, "utf8"));
  } catch {
    return;
  }
  for (const pid of pids) {
    if (/smartstock|electron/i.test(await imageName(pid))) await killTree(pid);
  }
  fs.rmSync(paths.pidFile, { force: true });
}

function waitForHttp(url, child, logFile, timeoutMs = 300000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let exited = false;
    child.once("exit", () => (exited = true));
    const attempt = () => {
      if (exited) return reject(new Error(`A SmartStock service stopped while starting. Details: ${logFile}`));
      if (Date.now() - started > timeoutMs) return reject(new Error(`A SmartStock service did not start in time. Details: ${logFile}`));
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => setTimeout(attempt, 500));
      req.setTimeout(2000, () => req.destroy());
    };
    attempt();
  });
}

function launch(name, script, cwd, env) {
  fs.mkdirSync(paths.logsDir, { recursive: true });
  const logFile = path.join(paths.logsDir, `${name}.log`);
  if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.old`);
  const fd = fs.openSync(logFile, "a");
  const child = spawn(process.execPath, [script], {
    cwd,
    env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", fd, fd],
    windowsHide: true,
  });
  fs.closeSync(fd);
  children.set(name, child);
  child.once("exit", () => children.delete(name));
  savePids();
  return { child, logFile };
}

// ── Public API ──

async function startServices(secrets, status = () => {}) {
  await reapStale();
  for (const [name, port] of [["API", PORTS.api], ["app", PORTS.frontend]]) {
    if (!(await isFree(port))) throw new Error(`Port ${port} (SmartStock ${name}) is used by another program. Close it and try again.`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(paths.resources, "manifest.json"), "utf8"));

  status("Starting the SmartStock server…");
  fs.mkdirSync(paths.mediaDir, { recursive: true });
  const backendDir = path.join(paths.resources, "backend");
  const api = launch("backend", path.join(backendDir, "dist", "main.js"), backendDir, {
    NODE_ENV: "desktop",
    HOST,
    PORT: String(PORTS.api),
    DATABASE_URL: `postgresql://smartstock_app:${secrets.app}@${HOST}:${PORTS.db}/smartstock?schema=public`,
    JWT_ACCESS_SECRET: secrets.jwt,
    FRONTEND_URL,
    MEDIA_STORAGE_DIR: paths.mediaDir,
  });
  await waitForHttp(`http://${HOST}:${PORTS.api}/api/v1`, api.child, api.logFile);

  status("Starting the SmartStock app…");
  const entry = path.join(paths.resources, manifest.frontendEntry);
  const web = launch("frontend", entry, path.dirname(entry), {
    NODE_ENV: "production",
    HOSTNAME: HOST,
    PORT: String(PORTS.frontend),
  });
  await waitForHttp(FRONTEND_URL, web.child, web.logFile);
}

async function stopServices() {
  await Promise.all([...children.values()].map((c) => killTree(c.pid)));
  children.clear();
  fs.rmSync(paths.pidFile, { force: true });
}

module.exports = { startServices, stopServices };
