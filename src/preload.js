const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("smartstockDesktop", {
  isDesktop: true,
  platform: process.platform,
  retry: () => ipcRenderer.invoke("desktop:retry"),
  openLogs: () => ipcRenderer.invoke("desktop:open-logs"),
});
