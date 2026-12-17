const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFile } = require("node:child_process");
const pg = require("pg");
const { HOST, PORTS, paths } = require("./config");
const { log } = require("./log");

// ── Constants ──

const OWNER = "smartstock";
const APP_ROLE = "smartstock_app";
const DB_NAME = "smartstock";

let server = null;
let owned = false;

// ── Helpers ──

// embedded-postgres is installed by scripts/stage-runtime.mjs (stage/ in development, resources/ when packaged)
function runtimeModules() {
  return path.join(paths.resources, "runtime", "node_modules");
}

function connection(user, password, database = DB_NAME) {
  return new pg.Client({ host: HOST, port: PORTS.db, user, password, database });
}

/** true: a SmartStock database answers; false: nothing listens. Anything else is reported, never waited on forever. */
async function canConnect(secrets) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const client = new pg.Client({ host: HOST, port: PORTS.db, user: OWNER, password: secrets.owner, database: "postgres", connectionTimeoutMillis: 5000 });
    try {
      await client.connect();
      return true;
    } catch (error) {
      if (error.code === "ECONNREFUSED") return false;
      if (error.code === "57P03") {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      throw new Error(
        `Port ${PORTS.db} is held by a database process that does not respond (${error.message}). Restart your PC, or end any postgres.exe left in Task Manager, then try again.`,
      );
    } finally {
      await client.end().catch(() => {});
    }
  }
  throw new Error("The SmartStock database is still starting. Try again in a moment.");
}

/** A connected client with owner rights, for work the low-privilege API role cannot do. */
async function openOwnerClient(secrets) {
  const client = connection(OWNER, secrets.owner);
  await client.connect();
  return client;
}

// ── Migrations ──
// Applies prisma/migrations/*/migration.sql in order inside one transaction each, remembering what ran.

async function migrate(secrets) {
  const dir = path.join(paths.resources, "backend", "prisma", "migrations");
  const names = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();

  const client = connection(OWNER, secrets.owner);
  await client.connect();
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS _desktop_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const done = new Set((await client.query("SELECT name FROM _desktop_migrations")).rows.map((r) => r.name));
    for (const name of names) {
      if (done.has(name)) continue;
      const sql = fs.readFileSync(path.join(dir, name, "migration.sql"), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO _desktop_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(`Database update ${name} failed: ${error.message}`);
      }
    }
    await ensureAppRole(client, secrets);
  } finally {
    await client.end();
  }
}

// The API runs as a low-privilege role so row-level security is enforced (same as scripts/create-app-role.mjs).
async function ensureAppRole(client, secrets) {
  const password = secrets.app.replace(/'/g, "''");
  const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [APP_ROLE]);
  if (!rows.length) await client.query(`CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
  else await client.query(`ALTER ROLE ${APP_ROLE} PASSWORD '${password}'`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`);
  await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`);
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${APP_ROLE}`);
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE}`);
}

// ── Lifecycle ──

async function startDatabase(secrets) {
  const { default: EmbeddedPostgres } = await import(pathToFileURL(path.join(runtimeModules(), "embedded-postgres", "dist", "index.js")).href);
  server = new EmbeddedPostgres({
    databaseDir: paths.dataDir,
    user: OWNER,
    password: secrets.owner,
    port: PORTS.db,
    persistent: true,
    // UTF8 is required to store Sinhala text (the Windows default is WIN1252)
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
  });

  if (!fs.existsSync(path.join(paths.dataDir, "PG_VERSION"))) {
    fs.rmSync(paths.dataDir, { recursive: true, force: true });
    await server.initialise();
  }

  // A database left running by a crashed session is simply reused.
  owned = false;
  if (await canConnect(secrets)) log("database: reusing a running instance");
  else {
    log("database: starting");
    await server.start();
    owned = true;
  }
  log("database: connected, applying updates");
  try {
    await server.createDatabase(DB_NAME);
  } catch {
    /* already exists */
  }
  await migrate(secrets);
}

// The library's own stop() force-kills Postgres, which is a crash as far as the data is concerned.
// pg_ctl "fast" mode finishes running work, flushes to disk and exits cleanly.
function pgCtl() {
  const root = path.join(runtimeModules(), "@embedded-postgres", `${{ win32: "windows", darwin: "darwin", linux: "linux" }[process.platform]}-${process.arch}`, "native", "bin");
  return path.join(root, process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl");
}

async function stopDatabase() {
  const wasStarted = server !== null;
  server = null;
  owned = false;
  if (!wasStarted || !fs.existsSync(path.join(paths.dataDir, "postmaster.pid"))) return;
  await new Promise((resolve) => {
    execFile(pgCtl(), ["stop", "-D", paths.dataDir, "-m", "fast", "-w", "-t", "60"], { windowsHide: true }, (error, _out, stderr) => {
      if (error) log(`database: pg_ctl stop reported: ${stderr || error.message}`);
      resolve();
    });
  });
  log("database: stopped");
}

module.exports = { startDatabase, stopDatabase, openOwnerClient };
