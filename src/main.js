const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, shell, session, Menu, Tray, ipcMain, dialog } = require("electron");
const { FRONTEND_URL, API_URL, paths } = require("./config");
const { loadSecrets } = require("./secrets");
const { startDatabase, stopDatabase } = require("./database");
const { startServices, stopServices } = require("./services");
const backup = require("./backup");
const { removeExpiry, createSession, endSessions } = require("./local-owner");
const pin = require("./pin");
const updater = require("./updater");
const { log } = require("./log");

// ── Constants ──

// pages of the web version that have no place here: reaching one means "signed out"
const SIGNED_OUT_PAGES = ["/", "/login", "/register"];
// nobody to invite, nothing to subscribe to and nothing to sign out of
const HIDDEN_ON_DESKTOP = 'a[href="/dashboard/subscription"], a[href="/dashboard/staff"], button[aria-label="Sign out"] { display: none !important; }';

// closing the window leaves SmartStock running, so the daily backup cannot wait for it to quit
const BACKUP_AFTER_HIDDEN_MS = 60 * 1000;
const BACKUP_CHECK_MS = 60 * 60 * 1000;
const ICON = path.join(__dirname, "..", "build", "icon.ico");

// ── State ──

let mainWindow = null;
let secrets = null;
let running = false;
let quitting = false;
let busy = false;
let locked = false;
let signedInAt = 0;
let pinWindow = null;
let tray = null;
let booting = false;
let backingUp = null;
let backupTimer = null;
let toldAboutTray = false;

// ── Helpers ──

function isInternal(target) {
  try {
    return new URL(target).origin === new URL(FRONTEND_URL).origin;
  } catch {
    return false;
  }
}

function showStatus(error) {
  if (!mainWindow) return;
  const query = error ? { error } : isFirstStart() ? { first: "1" } : {};
  mainWindow.loadFile(path.join(__dirname, "status.html"), { query });
}

// ── First start ──
// The first start after an install or update is slow while Windows checks the new files.

const startedFile = () => path.join(paths.userData, "started-version");

function isFirstStart() {
  try {
    return fs.readFileSync(startedFile(), "utf8") !== app.getVersion();
  } catch {
    return true;
  }
}

function setStatus(text) {
  if (!mainWindow) return;
  mainWindow.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(text)})`).catch(() => {});
}

function fromLocalPage(event) {
  return String(event.senderFrame?.url || "").startsWith("file:");
}

// ── Sign in and lock ──

async function openApp() {
  locked = false;
  signedInAt = Date.now();
  const { token, maxAgeSeconds } = await createSession(secrets);
  await session.defaultSession.cookies.set({
    url: API_URL,
    name: "refresh_token",
    value: token,
    path: "/api/v1/auth",
    httpOnly: true,
    sameSite: "lax",
    expirationDate: Math.floor(Date.now() / 1000) + maxAgeSeconds,
  });
  if (mainWindow) await mainWindow.loadURL(`${FRONTEND_URL}/dashboard`);
}

async function lock() {
  locked = true;
  // the screen is covered first, so it stays locked even if the database cannot be reached just now
  if (mainWindow) await mainWindow.loadFile(path.join(__dirname, "pin.html"), { query: { mode: "unlock" } });
  await session.defaultSession.cookies.remove(API_URL + "/auth", "refresh_token");
  await endSessions(secrets).catch((error) => log(`lock: ${error.message}`));
}

const enter = () => (pin.isSet() ? lock() : openApp());

function onNavigated(url) {
  if (!running || locked || !isInternal(url) || !SIGNED_OUT_PAGES.includes(new URL(url).pathname)) return;
  // signing in again straight away would loop, so a second bounce is reported instead
  if (Date.now() - signedInAt < 5000) return showStatus("SmartStock could not open your business. Try again.");
  enter().catch((error) => showStatus(error.message));
}

/** Data actions in the menu must not work around the PIN. */
function whenUnlocked(action) {
  return () => {
    if (!running || locked) return dialog.showMessageBox(mainWindow, { type: "info", message: "Unlock SmartStock first." });
    return action();
  };
}

function openPinSettings() {
  if (pinWindow) return pinWindow.focus();
  pinWindow = new BrowserWindow({
    parent: mainWindow,
    modal: true,
    width: 420,
    height: 520,
    title: "PIN lock",
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  pinWindow.removeMenu();
  pinWindow.on("closed", () => (pinWindow = null));
  pinWindow.loadFile(path.join(__dirname, "pin.html"), { query: { mode: "settings", set: pin.isSet() ? "1" : "0" } });
}

// ── Start / stop ──

async function boot() {
  booting = true;
  try {
    secrets = secrets || loadSecrets(paths.secretsFile);
    setStatus("Opening your data…");
    log("boot: starting database");
    await startDatabase(secrets);
    log("boot: database ready, starting services");
    await removeExpiry(secrets);
    await startServices(secrets, setStatus);
    log("boot: services ready");
    fs.writeFileSync(startedFile(), app.getVersion());
    running = true;
    await enter();
  } catch (error) {
    log(`boot failed: ${error.stack || error}`);
    await shutdownServices();
    showStatus(error.message || String(error));
    showWindow();
  } finally {
    booting = false;
  }
}

async function shutdownServices() {
  running = false;
  await stopServices();
  await stopDatabase();
}

/** Stops everything, runs fn while the data is quiet, then starts again. */
async function withServicesStopped(fn) {
  if (busy) return;
  busy = true;
  try {
    showStatus();
    setStatus("Please wait…");
    await shutdownServices();
    await fn();
  } catch (error) {
    dialog.showErrorBox("SmartStock", error.message || String(error));
  } finally {
    busy = false;
    await boot();
  }
}

// ── Background ──

function showWindow() {
  clearTimeout(backupTimer);
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideToTray() {
  pinWindow?.close();
  mainWindow.hide();
  if (running && !locked && pin.isSet()) lock().catch((error) => log(`lock failed: ${error.message}`));
  scheduleBackup(BACKUP_AFTER_HIDDEN_MS);
  if (toldAboutTray) return;
  toldAboutTray = true;
  tray.displayBalloon({ title: "SmartStock is still running", content: "Open it from this icon. Right-click the icon to quit.", icon: ICON });
}

function scheduleBackup(delay) {
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    backingUp = backupWhileHidden().finally(() => {
      backingUp = null;
      if (mainWindow && !mainWindow.isVisible()) scheduleBackup(BACKUP_CHECK_MS);
    });
  }, delay);
}

/** Takes today's backup if it is missing. The page on screen is left as it is. */
async function backupWhileHidden() {
  if (!running || busy || quitting || mainWindow?.isVisible() || !backup.dailyBackupDue()) return;
  busy = true;
  try {
    await shutdownServices();
    backup.dailyBackup();
    log("backup: daily copy taken");
  } catch (error) {
    log(`backup failed: ${error.stack || error}`);
  }
  try {
    if (quitting) return;
    await startDatabase(secrets);
    await removeExpiry(secrets);
    await startServices(secrets);
    running = true;
  } catch (error) {
    log(`restart after backup failed: ${error.stack || error}`);
    await shutdownServices();
    showStatus(error.message || String(error));
  } finally {
    busy = false;
  }
}

function createTray() {
  tray = new Tray(ICON);
  tray.setToolTip("SmartStock");
  tray.setContextMenu(Menu.buildFromTemplate([{ label: "Open SmartStock", click: showWindow }, { type: "separator" }, { label: "Quit SmartStock", click: () => app.quit() }]));
  tray.on("click", showWindow);
}

// ── Update ──

async function installUpdate() {
  const state = updater.updateState();
  if (!state || state.percent !== null || busy) return;
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "question",
    buttons: ["Update now", "Later"],
    defaultId: 0,
    cancelId: 1,
    message: `Update SmartStock to version ${state.version}?`,
    detail: "The update is downloaded, then SmartStock closes and the setup opens. Your data is kept.",
  });
  if (answer.response !== 0) return;
  try {
    await updater.downloadUpdate();
    busy = true;
    showStatus();
    await shutdownServices();
    backup.dailyBackup();
    quitting = true; // services are already stopped, so quitting must not wait for them
    updater.runSetup();
  } catch (error) {
    log(`update failed: ${error.stack || error}`);
    dialog.showErrorBox("SmartStock", `The update did not finish: ${error.message}`);
    if (!running && busy) {
      busy = false;
      await boot();
    }
  }
}

// ── Menu ──

function buildMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        { label: "PIN lock…", click: whenUnlocked(openPinSettings) },
        {
          label: "Lock now",
          accelerator: "CmdOrCtrl+L",
          click: whenUnlocked(() => (pin.isSet() ? lock() : openPinSettings())),
        },
        { type: "separator" },
        {
          label: "Back up data…",
          click: whenUnlocked(async () => {
            const pick = await dialog.showOpenDialog(mainWindow, { title: "Choose where to save the backup", properties: ["openDirectory", "createDirectory"] });
            if (pick.canceled || !pick.filePaths[0]) return;
            await withServicesStopped(async () => {
              const target = backup.backupTo(pick.filePaths[0]);
              dialog.showMessageBox(mainWindow, { type: "info", message: "Backup complete", detail: target });
            });
          }),
        },
        {
          label: "Restore from backup…",
          click: whenUnlocked(async () => {
            const pick = await dialog.showOpenDialog(mainWindow, { title: "Choose a SmartStock backup folder", properties: ["openDirectory"] });
            if (pick.canceled || !pick.filePaths[0]) return;
            const folder = pick.filePaths[0];
            if (!backup.isBackup(folder)) return dialog.showErrorBox("SmartStock", "That folder is not a SmartStock backup.");
            const ok = await dialog.showMessageBox(mainWindow, {
              type: "warning",
              buttons: ["Restore", "Cancel"],
              defaultId: 1,
              cancelId: 1,
              message: "Replace the current data with this backup?",
              detail: "The current data is kept aside in the SmartStock data folder (before-restore-…), not deleted.",
            });
            if (ok.response !== 0) return;
            await withServicesStopped(async () => {
              backup.restoreFrom(folder);
              secrets = null;
            });
          }),
        },
        { type: "separator" },
        { label: "Open data folder", click: () => shell.openPath(paths.userData) },
        { label: "Open logs folder", click: () => shell.openPath(paths.logsDir) },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { label: "View", submenu: [{ role: "reload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { label: "Help", submenu: [{ label: `SmartStock ${app.getVersion()}`, enabled: false }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── Window ──

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: "SmartStock",
    icon: ICON,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.on("dom-ready", () => mainWindow.webContents.insertCSS(HIDDEN_ON_DESKTOP));
  mainWindow.webContents.on("did-navigate", (_e, url) => onNavigated(url));
  mainWindow.webContents.on("did-navigate-in-page", (_e, url) => onNavigated(url));

  // Keep navigation inside the local app; everything else opens in the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternal(url)) return { action: "allow" };
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith("file:") || isInternal(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  mainWindow.webContents.on("did-fail-load", (_e, code, _d, _u, isMainFrame) => {
    if (isMainFrame && running && code !== -3) showStatus("The SmartStock app stopped responding. Try again.");
  });
  mainWindow.on("close", (event) => {
    // a start that failed has nothing to keep running
    if (quitting || !(running || booting || busy)) return;
    event.preventDefault();
    hideToTray();
  });
  mainWindow.on("closed", () => (mainWindow = null));

  showStatus();
}

// ── Lifecycle ──

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  ipcMain.handle("desktop:retry", (event) => {
    if (fromLocalPage(event) && !busy) boot();
  });
  ipcMain.handle("desktop:open-logs", (event) => {
    if (fromLocalPage(event)) shell.openPath(paths.logsDir);
  });

  ipcMain.handle("desktop:update-state", () => updater.updateState());
  ipcMain.handle("desktop:update-install", (event) => {
    if (isInternal(event.senderFrame?.url)) return installUpdate();
  });
  ipcMain.handle("desktop:pin-unlock", async (event, request) => {
    if (!fromLocalPage(event) || !locked) return { error: "Not allowed." };
    try {
      pin.unlock(request);
      await openApp();
      return {};
    } catch (error) {
      return { error: error.message };
    }
  });
  ipcMain.handle("desktop:pin-change", (event, request) => {
    if (!fromLocalPage(event) || locked) return { error: "Not allowed." };
    try {
      return { code: pin.change(request) };
    } catch (error) {
      return { error: error.message };
    }
  });

  app.whenReady().then(() => {
    fs.mkdirSync(paths.userData, { recursive: true });
    buildMenu();

    // Only the local app may use the camera (barcode scanner); deny the rest.
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const allowed = ["media", "clipboard-sanitized-write"].includes(permission);
      callback(allowed && isInternal(details.requestingUrl || wc.getURL()));
    });

    createTray();
    createWindow();
    boot();
    // a development run has no release to compare with
    if (app.isPackaged) updater.watchForUpdates({ onChange: (state) => mainWindow?.webContents.send("desktop:update", state), log });
  });

  // Stop the database cleanly (and take the daily backup) before the process ends.
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    Promise.resolve(backingUp)
      .then(shutdownServices)
      .then(() => backup.dailyBackup())
      .catch(() => {})
      .finally(() => app.exit(0));
  });

  app.on("window-all-closed", () => app.quit());
}
