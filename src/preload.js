const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("smartstockDesktop", {
  isDesktop: true,
  platform: process.platform,
  retry: () => ipcRenderer.invoke("desktop:retry"),
  openLogs: () => ipcRenderer.invoke("desktop:open-logs"),
  pin: {
    unlock: (request) => ipcRenderer.invoke("desktop:pin-unlock", request),
    change: (request) => ipcRenderer.invoke("desktop:pin-change", request),
  },
});

// ── Update button ──
// Added by the desktop app over the web screens, and only while a newer version exists.

function showUpdate(state) {
  if (!location.protocol.startsWith("http")) return;
  let button = document.getElementById("desktop-update");
  if (!state) return button?.remove();
  if (!button) {
    button = document.createElement("button");
    button.id = "desktop-update";
    button.type = "button";
    button.style.cssText =
      "position:fixed;right:20px;bottom:20px;z-index:2147483647;padding:10px 18px;border:0;border-radius:999px;background:#2563eb;color:#fff;font:600 14px system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.3);cursor:pointer";
    button.onclick = () => ipcRenderer.invoke("desktop:update-install");
    document.documentElement.appendChild(button);
  }
  button.disabled = state.percent !== null;
  button.textContent = state.percent === null ? `Update software (${state.version})` : `Downloading update… ${state.percent}%`;
}

ipcRenderer.on("desktop:update", (_event, state) => showUpdate(state));
window.addEventListener("DOMContentLoaded", async () => showUpdate(await ipcRenderer.invoke("desktop:update-state")));
