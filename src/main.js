const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, shell, session, Menu, ipcMain, dialog } = require("electron");
const { FRONTEND_URL, paths } = require("./config");
const { loadSecrets } = require("./secrets");
const { startDatabase, stopDatabase } = require("./database");
const { startServices, stopServices } = require("./services");
const backup = require("./backup");
const { log } = require("./log");

// ── State ──

let mainWindow = null;
let secrets = null;
let running = false;
let quitting = false;
let busy = false;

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
  mainWindow.loadFile(path.join(__dirname, "status.html"), error ? { query: { error } } : undefined);
}

function setStatus(text) {
  if (!mainWindow) return;
  mainWindow.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(text)})`).catch(() => {});
}

function fromLocalPage(event) {
  return String(event.senderFrame?.url || "").startsWith("file:");
}

// ── Start / stop ──

async function boot() {
  try {
    secrets = secrets || loadSecrets(paths.secretsFile);
    setStatus("Opening your data…");
    log("boot: starting database");
    await startDatabase(secrets);
    log("boot: database ready, starting services");
    await startServices(secrets, setStatus);
    log("boot: services ready");
    running = true;
    if (mainWindow) mainWindow.loadURL(FRONTEND_URL);
  } catch (error) {
    log(`boot failed: ${error.stack || error}`);
    await shutdownServices();
    showStatus(error.message || String(error));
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

// ── Menu ──

function buildMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        {
          label: "Back up data…",
          click: async () => {
            const pick = await dialog.showOpenDialog(mainWindow, { title: "Choose where to save the backup", properties: ["openDirectory", "createDirectory"] });
            if (pick.canceled || !pick.filePaths[0]) return;
            await withServicesStopped(async () => {
              const target = backup.backupTo(pick.filePaths[0]);
              dialog.showMessageBox(mainWindow, { type: "info", message: "Backup complete", detail: target });
            });
          },
        },
        {
          label: "Restore from backup…",
          click: async () => {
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
          },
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
    icon: path.join(__dirname, "..", "build", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());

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
  mainWindow.on("closed", () => (mainWindow = null));

  showStatus();
}

// ── Lifecycle ──

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  ipcMain.handle("desktop:retry", (event) => {
    if (fromLocalPage(event) && !busy) boot();
  });
  ipcMain.handle("desktop:open-logs", (event) => {
    if (fromLocalPage(event)) shell.openPath(paths.logsDir);
  });

  app.whenReady().then(() => {
    fs.mkdirSync(paths.userData, { recursive: true });
    buildMenu();

    // Only the local app may use the camera (barcode scanner); deny the rest.
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const allowed = ["media", "clipboard-sanitized-write"].includes(permission);
      callback(allowed && isInternal(details.requestingUrl || wc.getURL()));
    });

    createWindow();
    boot();
  });

  // Stop the database cleanly (and take the daily backup) before the process ends.
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    shutdownServices()
      .then(() => backup.dailyBackup())
      .catch(() => {})
      .finally(() => app.exit(0));
  });

  app.on("window-all-closed", () => app.quit());
}
