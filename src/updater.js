const { autoUpdater } = require("electron-updater");

// ── Software updates ──
// Looks for a newer GitHub release. Without internet the check fails quietly and no button is shown.

const CHECK_EVERY = 6 * 60 * 60 * 1000;

let state = null; // null = up to date: nothing is shown
let notify = () => {};

function set(next) {
  state = next;
  notify(state);
}

/** `onChange` receives null, or { version, percent } where percent is null until the download starts. */
function watchForUpdates({ onChange, log }) {
  notify = onChange;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;
  autoUpdater.on("update-available", (info) => set({ version: info.version, percent: null }));
  autoUpdater.on("update-not-available", () => set(null));
  autoUpdater.on("download-progress", (p) => state && set({ ...state, percent: Math.floor(p.percent) }));
  autoUpdater.on("error", (error) => log(`update: ${error.message}`));
  const check = () => {
    // a running download must not be restarted by the timer
    if (state?.percent == null) autoUpdater.checkForUpdates().catch(() => {});
  };
  check();
  setInterval(check, CHECK_EVERY).unref();
}

async function downloadUpdate() {
  set({ ...state, percent: 0 });
  try {
    await autoUpdater.downloadUpdate();
  } catch (error) {
    set({ ...state, percent: null }); // the button comes back for another try
    throw error;
  }
}

/** Opens the setup wizard and quits. The caller must have stopped the services, or their files stay locked. */
const runSetup = () => autoUpdater.quitAndInstall(false, true);

module.exports = { watchForUpdates, downloadUpdate, runSetup, updateState: () => state };
