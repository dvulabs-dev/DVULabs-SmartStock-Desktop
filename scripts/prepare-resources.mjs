import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── Paths ──
// Builds the backend and frontend repos and copies what the desktop app needs into stage/.

const desktop = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const backend = path.resolve(process.env.BACKEND_DIR ?? path.join(desktop, "..", "DVULabs-SmartStock-Backend"));
const frontend = path.resolve(process.env.FRONTEND_DIR ?? path.join(desktop, "..", "DVULabs-SmartStock-Frontend"));
const stage = path.join(desktop, "stage");
const API_URL = "http://127.0.0.1:38601/api/v1";

const run = (cmd, cwd, env = {}) => execSync(cmd, { cwd, stdio: "inherit", env: { ...process.env, ...env } });

for (const dir of [backend, frontend]) {
  if (!existsSync(path.join(dir, "package.json"))) throw new Error(`Repo not found: ${dir}`);
}

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// ── Backend ──

console.log("\n[1/4] Building the backend");
run("npm run build", backend);
const stageBackend = path.join(stage, "backend");
mkdirSync(stageBackend, { recursive: true });
cpSync(path.join(backend, "dist"), path.join(stageBackend, "dist"), { recursive: true });
cpSync(path.join(backend, "prisma", "migrations"), path.join(stageBackend, "prisma", "migrations"), { recursive: true });
cpSync(path.join(backend, "package.json"), path.join(stageBackend, "package.json"));
cpSync(path.join(backend, "package-lock.json"), path.join(stageBackend, "package-lock.json"));
run("npm ci --production --ignore-scripts --no-audit --no-fund", stageBackend);
// main.js imports dotenv, which the backend lists only as a development dependency (it has none of its own)
cpSync(path.join(backend, "node_modules", "dotenv"), path.join(stageBackend, "node_modules", "dotenv"), { recursive: true });

// ── Frontend ──
// NEXT_PUBLIC_API_URL is baked into the browser bundle, so it must be the fixed local API address.

console.log("\n[2/4] Building the frontend");
run("npm run build", frontend, { NEXT_PUBLIC_API_URL: API_URL });
const standalone = path.join(frontend, ".next", "standalone");

function findServer(dir, depth = 0) {
  if (existsSync(path.join(dir, "server.js"))) return dir;
  if (depth >= 3) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name === ".next") continue;
    const hit = findServer(path.join(dir, entry.name), depth + 1);
    if (hit) return hit;
  }
  return null;
}

const serverDir = findServer(standalone);
if (!serverDir) throw new Error("Next.js standalone server.js not found; is output: 'standalone' set?");
const stageFrontend = path.join(stage, "frontend");
cpSync(standalone, stageFrontend, { recursive: true });
const appDir = path.join(stageFrontend, path.relative(standalone, serverDir));
cpSync(path.join(frontend, ".next", "static"), path.join(appDir, ".next", "static"), { recursive: true });
if (existsSync(path.join(frontend, "public"))) cpSync(path.join(frontend, "public"), path.join(appDir, "public"), { recursive: true });

// ── Manifest ──

console.log("\n[3/4] Installing the database runtime");
run("node scripts/stage-runtime.mjs", desktop);

console.log("\n[4/4] Writing manifest");
const entry = path.relative(stage, path.join(appDir, "server.js")).split(path.sep).join("/");
writeFileSync(path.join(stage, "manifest.json"), JSON.stringify({ frontendEntry: entry, builtAt: new Date().toISOString() }, null, 2));
console.log(`Done. Frontend entry: ${entry}`);
