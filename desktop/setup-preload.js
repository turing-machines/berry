// The setup window's bridge: one command in (the key, or nothing), the
// installer's own lines out. Nothing else crosses.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('berry', {
    go: key => ipcRenderer.send('setup:go', key),
    onState: handler => ipcRenderer.on('setup:state', (_event, state) => handler(state)),
    onLog: handler => ipcRenderer.on('setup:log', (_event, line) => handler(line)),
});
