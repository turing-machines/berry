const { contextBridge, ipcRenderer } = require('electron')
const connect = async (channel, ...args) => {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (result.error) throw new Error(result.error)
  return result.connection
}

contextBridge.exposeInMainWorld('berry', Object.freeze({
  connection: () => connect('machine:connect'),
  configure: key => connect('machine:configure', key),
  onStartup: listener => {
    const changed = (_event, state) => listener(state)
    ipcRenderer.on('machine:status', changed)
    ipcRenderer.send('machine:observe')
    return () => ipcRenderer.removeListener('machine:status', changed)
  },
  onResume: listener => {
    const resume = () => listener()
    ipcRenderer.on('app:resume', resume)
    return () => ipcRenderer.removeListener('app:resume', resume)
  },
  browser: Object.freeze({ present: bounds => ipcRenderer.invoke('browser:present', bounds) }),
}))
