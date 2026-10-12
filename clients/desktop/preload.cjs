const { contextBridge, ipcRenderer } = require('electron')
const connect = async (channel, ...args) => {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (result.error) throw new Error(result.error)
  return result.connection
}

contextBridge.exposeInMainWorld('berry', Object.freeze({
  loggingLevel: process.argv.find(value => value.startsWith('--berry-log-level='))?.slice('--berry-log-level='.length) ?? 'info',
  diagnostic: line => typeof line === 'string' && line.length <= 8192 ? ipcRenderer.invoke('app:diagnostic', line) : Promise.resolve(false),
  chrome: Object.freeze({platform: process.platform, colors: value => ipcRenderer.invoke('view:colors', value)}),
  view: JSON.parse(Buffer.from(process.argv.find(value => value.startsWith('--berry-view='))?.slice('--berry-view='.length) ?? '', 'base64').toString('utf8')),
  savedConnection: () => ipcRenderer.invoke('view:connection'),
  saveConnection: (connection, identity) => ipcRenderer.invoke('view:save', connection, identity),
  open: target => ipcRenderer.invoke('view:open', target),
  openExternal: url => ipcRenderer.invoke('view:external', url),
  shortcut: target => ipcRenderer.invoke('view:shortcut', target),
  close: () => ipcRenderer.invoke('view:close'),
  notify: notice => ipcRenderer.invoke('notifications:show', notice),
  onDestination: listener => {
    const receive = (_event, target) => listener(target)
    ipcRenderer.on('view:destination', receive)
    return () => ipcRenderer.removeListener('view:destination', receive)
  },
  onFrameFailure: listener => {
    const receive = (_event, failure) => listener(failure)
    ipcRenderer.on('view:frame-failure', receive)
    return () => ipcRenderer.removeListener('view:frame-failure', receive)
  },
  connection: () => connect('machine:connect'),
  reopen: machineId => connect('machine:reopen', machineId),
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
