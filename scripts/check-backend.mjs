import { existsSync, readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── Packaged backend check ──
// Every package the built backend imports must be inside its own node_modules. Running from the project folder
// hides a missing one, because Node also searches the parent folders; an installed copy has none.

const backend = path.resolve(fileURLToPath(new URL("../stage/backend", import.meta.url)));
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|^import\s+|\brequire\(\s*)['"]([^'"./][^'"]*)['"]/gm;
const missing = new Set();

for (const file of readdirSync(path.join(backend, "dist"), { recursive: true })) {
  if (!file.endsWith(".js") || file.endsWith(".spec.js")) continue;
  for (const [, specifier] of readFileSync(path.join(backend, "dist", file), "utf8").matchAll(IMPORT)) {
    if (specifier.startsWith("node:") || builtinModules.includes(specifier.split("/")[0])) continue;
    const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
    if (!existsSync(path.join(backend, "node_modules", name, "package.json"))) missing.add(name);
  }
}

if (missing.size) throw new Error(`The packaged backend is missing: ${[...missing].join(", ")}. Run npm run stage again.`);
console.log("Backend packages: all present");
