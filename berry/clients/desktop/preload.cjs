// The preload is the WHOLE bridge: the
// product page runs sandboxed with context isolation, and the only
// thing the shell hands it is this typed, read-only API surface.
// Every method is a narrow ipc ask; nothing else from Electron ever
// crosses this line.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("berryShell", {
  shell: "berry-desktop",
  themePreference: () => ipcRenderer.invoke("chrome:preference"),
  localStatus: () => ipcRenderer.invoke("local:status"),
  localConfigure: configuration => ipcRenderer.invoke("local:configure", configuration),
  localStart: () => ipcRenderer.invoke("local:start"),
  localConnect: origin => ipcRenderer.invoke("local:connect", origin),
  localConnectCancel: () => ipcRenderer.invoke("local:connect-cancel"),
  localDisconnect: () => ipcRenderer.invoke("local:disconnect"),
  accountWorkspace: () => ipcRenderer.invoke("account:workspace"),
  accountSignOut: () => ipcRenderer.invoke("account:sign-out"),
  devConnect: () => ipcRenderer.invoke("dev:connect"),
  openProfile: () => ipcRenderer.invoke("account:open"),
  socialSignIn: provider => ipcRenderer.invoke("account:social", provider),
  cancelSocialSignIn: () => ipcRenderer.invoke("account:social-cancel"),
  // The client HANDS its resolved appearance so the native window
  // chrome — the caption buttons on the hidden title bar — wears the
  // same color scheme as the page. Fire-and-forget.
  theme: (appearance) => {
    void ipcRenderer.invoke("chrome:theme", appearance)
  },
  // Bind the machine's pane HOST wire to a <webview> guest by its
  // webContents id — the shell attaches the guest's debugger and
  // bridges the driving protocol; the page never touches either.
  paneHost: (guestId, wireUrl) => ipcRenderer.invoke("pane:host", guestId, wireUrl),
  paneRelease: (wireUrl) => ipcRenderer.invoke("pane:release", wireUrl),
})
