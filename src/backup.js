const fs = require("node:fs");
const path = require("node:path");
const { paths } = require("./config");

// ── Constants ──

const KEEP_DAILY = 7;

// ── Helpers ──
// A backup is a folder holding pgdata/ and media/. The database must be stopped while it is copied.

function copyInto(target) {
  fs.mkdirSync(target, { recursive: true });
  fs.cpSync(paths.dataDir, path.join(target, "pgdata"), { recursive: true });
  if (fs.existsSync(paths.mediaDir)) fs.cpSync(paths.mediaDir, path.join(target, "media"), { recursive: true });
  // the saved passwords are needed to open a copied database on another PC
  fs.copyFileSync(paths.secretsFile, path.join(target, "secrets.json"));
}

function stamp() {
  return new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
}

// ── Public API ──

function backupTo(folder) {
  const target = path.join(folder, `SmartStock-backup-${stamp()}`);
  copyInto(target);
  return target;
}

function todaysFolder() {
  return path.join(paths.backupsDir, `auto-${new Date().toISOString().slice(0, 10)}`);
}

function dailyBackupDue() {
  return !fs.existsSync(todaysFolder()) && fs.existsSync(paths.dataDir);
}

/** Keeps one automatic copy per day (the newest few) in the app's own folder. */
function dailyBackup() {
  if (!dailyBackupDue()) return;
  copyInto(todaysFolder());
  const old = fs
    .readdirSync(paths.backupsDir)
    .filter((n) => n.startsWith("auto-"))
    .sort()
    .slice(0, -KEEP_DAILY);
  for (const n of old) fs.rmSync(path.join(paths.backupsDir, n), { recursive: true, force: true });
}

function isBackup(folder) {
  return fs.existsSync(path.join(folder, "pgdata", "PG_VERSION")) && fs.existsSync(path.join(folder, "secrets.json"));
}

/** Replaces the current data with a backup; the current data is kept aside, never deleted. */
function restoreFrom(folder) {
  const aside = path.join(paths.userData, `before-restore-${stamp()}`);
  fs.mkdirSync(aside, { recursive: true });
  for (const p of [paths.dataDir, paths.mediaDir, paths.secretsFile]) {
    if (fs.existsSync(p)) fs.renameSync(p, path.join(aside, path.basename(p)));
  }
  fs.cpSync(path.join(folder, "pgdata"), paths.dataDir, { recursive: true });
  if (fs.existsSync(path.join(folder, "media"))) fs.cpSync(path.join(folder, "media"), paths.mediaDir, { recursive: true });
  fs.copyFileSync(path.join(folder, "secrets.json"), paths.secretsFile);
  return aside;
}

module.exports = { backupTo, dailyBackup, dailyBackupDue, isBackup, restoreFrom };
