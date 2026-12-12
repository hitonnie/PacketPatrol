/**
 * Desktop-only bridge: gives the game a real autosave file on disk.
 * This is the only thing the page can reach outside the browser sandbox.
 * Calls are synchronous so the final save on close finishes before the window goes away.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('packetPatrolDesktop', {
  saveLocation: ipcRenderer.sendSync('packet-patrol:save-location'),
  readSave: (fromBackup = false) => ipcRenderer.sendSync('packet-patrol:save-read', fromBackup),
  writeSave: (json, preserveBackup = false) => ipcRenderer.sendSync('packet-patrol:save-write', json, preserveBackup),
  openSaveFolder: () => ipcRenderer.invoke('packet-patrol:save-open-folder'),
});
