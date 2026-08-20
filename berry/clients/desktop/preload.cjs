// The preload is the WHOLE bridge (the legacy's security canon): the
// product page runs sandboxed with context isolation, and the only
// thing the shell hands it is this typed, read-only capability face.
// Every method is a narrow ipc ask; nothing else from Electron ever
// crosses this line.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("berryShell", {
  shell: "berry-desktop",
  version: "1",
  // The glass HANDS its resolved appearance so the native window
  // chrome — the caption buttons on the hidden title bar — wears the
  // same sky as the page. Fire-and-forget.
  theme: (appearance) => {
    void ipcRenderer.invoke("chrome:theme", appearance)
  },
})
