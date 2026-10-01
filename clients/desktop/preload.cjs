const { contextBridge, ipcRenderer } = require('electron')
const connect = async (channel, ...args) => {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (result.error) throw new Error(result.error)
  return result.connection
}

let destinationListener
const pendingDestinations = []
ipcRenderer.on('app:destination', (_event, destination) => {
  if (typeof destination !== 'string') return
  if (destinationListener) destinationListener(destination)
  else if (pendingDestinations.length < 16) pendingDestinations.push(destination)
})

contextBridge.exposeInMainWorld('berry', Object.freeze({
  connection: () => connect('machine:connect'),
  configure: key => connect('machine:configure', key),
  openWindow: destination => ipcRenderer.invoke('window:open', destination),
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
  onDestination: listener => {
    if (destinationListener) throw new Error('Destination listener already registered')
    destinationListener = listener
    for (const destination of pendingDestinations.splice(0)) listener(destination)
    return () => { if (destinationListener === listener) destinationListener = undefined }
  },
  browser: Object.freeze({ present: bounds => ipcRenderer.invoke('browser:present', bounds) }),
}))
