import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── Runtime packages ──
// embedded-postgres (and its Windows binaries) are installed into stage/runtime so the packaged app can load
// them from resources/runtime; electron-builder skips development dependencies and lists every OS's binaries.

const desktop = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const dir = path.join(desktop, "stage", "runtime");

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
writeFileSync(
  path.join(dir, "package.json"),
  JSON.stringify({ name: "smartstock-runtime", private: true, dependencies: { "embedded-postgres": "18.7.0-beta.19" } }, null, 2),
);
execSync("npm install --production --no-audit --no-fund", { cwd: dir, stdio: "inherit" });

// ── Visual C++ runtime ──
// The Postgres binaries need these and a clean Windows PC may not have them, so they ship next to postgres.exe.

const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const postgresBin = path.join(dir, "node_modules", "@embedded-postgres", "windows-x64", "native", "bin");
for (const dll of ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"]) {
  copyFileSync(path.join(system32, dll), path.join(postgresBin, dll));
}
