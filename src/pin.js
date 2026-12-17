const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { paths } = require("./config");

// ── Optional PIN ──
// Only salted hashes are stored. It keeps other people out of the app; it does not encrypt the data.

const file = path.join(paths.userData, "pin.json");
let failures = 0;
let blockedUntil = 0;

const hash = (value, salt) => crypto.scryptSync(value, salt, 32).toString("hex");
const seal = (value) => {
  const salt = crypto.randomBytes(16).toString("hex");
  return { salt, hash: hash(value, salt) };
};
const matches = (value, sealed) => crypto.timingSafeEqual(Buffer.from(hash(value, sealed.salt), "hex"), Buffer.from(sealed.hash, "hex"));
const normalize = (code) => String(code).replace(/[\s-]/g, "").toUpperCase();

function read() {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`The PIN file cannot be read: ${file}`);
  }
}

const isSet = () => fs.existsSync(file);

/** Throws when too many wrong tries were made, or the value is wrong. */
function check(value, sealed, message) {
  const wait = Math.ceil((blockedUntil - Date.now()) / 1000);
  if (wait > 0) throw new Error(`Too many wrong tries. Wait ${wait} seconds.`);
  if (!matches(value, sealed)) {
    if (++failures >= 5) {
      failures = 0;
      blockedUntil = Date.now() + 60_000;
    }
    throw new Error(message);
  }
  failures = 0;
}

function unlock({ pin, recoveryCode }) {
  const saved = read();
  if (!saved) return;
  if (recoveryCode) {
    check(normalize(recoveryCode), saved.recovery, "That recovery code is not correct.");
    fs.rmSync(file, { force: true });
  } else check(String(pin), saved.pin, "That PIN is not correct.");
}

/** Creates, changes or (with `pin: null`) removes the PIN. Returns the new recovery code, shown only once. */
function change({ pin, currentPin }) {
  const saved = read();
  if (saved) check(String(currentPin), saved.pin, "The current PIN is not correct.");
  if (pin === null) {
    fs.rmSync(file, { force: true });
    return null;
  }
  if (!/^\d{4,8}$/.test(pin)) throw new Error("The PIN must be 4 to 8 digits.");
  const code = crypto.randomBytes(6).toString("hex").toUpperCase();
  fs.writeFileSync(file, JSON.stringify({ pin: seal(pin), recovery: seal(code) }), { mode: 0o600 });
  return code;
}

module.exports = { isSet, unlock, change };
