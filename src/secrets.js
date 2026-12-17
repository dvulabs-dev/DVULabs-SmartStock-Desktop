const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// ── Secrets ──
// Generated once per installation and kept next to the data, so no .env file is needed.

function loadSecrets(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved.jwt && saved.owner && saved.app) return saved;
  } catch {
    /* first run */
  }
  const secrets = {
    jwt: crypto.randomBytes(48).toString("base64url"),
    owner: crypto.randomBytes(24).toString("hex"),
    app: crypto.randomBytes(24).toString("hex"),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  return secrets;
}

module.exports = { loadSecrets };
