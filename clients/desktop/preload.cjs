const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('berry', Object.freeze({
  connection: () => ipcRenderer.invoke('machine:connect'),
  configure: key => ipcRenderer.invoke('machine:configure', key),
}))
