const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('berry', Object.freeze({
  connection: () => ipcRenderer.invoke('machine:connect'),
  configure: key => ipcRenderer.invoke('machine:configure', key),
  onResume: listener => {
    const resume = () => listener()
    ipcRenderer.on('app:resume', resume)
    return () => ipcRenderer.removeListener('app:resume', resume)
  },
  browser: Object.freeze({ present: bounds => ipcRenderer.invoke('browser:present', bounds) }),
}))
