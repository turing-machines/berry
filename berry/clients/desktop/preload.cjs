// The preload is the WHOLE bridge: the
// product page runs sandboxed with context isolation, and the only
// thing the shell hands it is this typed, read-only API surface.
// Every method is a narrow ipc ask; nothing else from Electron ever
// crosses this line.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("berryShell", {
  shell: "berry-desktop",
  // Windows gives the computer's own sound (loopback) to a display request; the shell grants it to Glass alone.
  systemAudio: process.platform === "win32",
  resetPresentation: () => ipcRenderer.invoke("machine:reset-presentation"),
  themePreference: () => ipcRenderer.invoke("chrome:preference"),
  desktopPreferences: value => ipcRenderer.invoke("desktop:preferences", value),
  exportData: () => ipcRenderer.invoke("desktop:export-data"),
  updates: (action, value) => ipcRenderer.invoke("desktop:updates", action, value),
  onUpdatePreparation: listener => {
    const receive = (_event, nonce, action) => {
      Promise.resolve().then(() => listener(action)).then(
        result => ipcRenderer.send("desktop:update-prepared", nonce, result),
        () => ipcRenderer.send("desktop:update-prepared", nonce, { ready: false, reason: "The workspace could not be saved. Please try again." }),
      )
    }
    ipcRenderer.on("desktop:update-prepare", receive)
    return () => ipcRenderer.removeListener("desktop:update-prepare", receive)
  },
  onUpdate: listener => {
    const receive = (_event, value) => listener(value)
    ipcRenderer.on("desktop:update-state", receive)
    return () => ipcRenderer.removeListener("desktop:update-state", receive)
  },
  accountWorkspace: () => ipcRenderer.invoke("account:workspace"),
  accountSignOut: () => ipcRenderer.invoke("account:sign-out"),
  // The account lives in the app on every client; the shell only carries its requests with the session it holds.
  accountRequest: request => ipcRenderer.invoke("account:request", request),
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
  // A reply that landed while the person was away is posted as the system's own
  // notification; tapping it brings the window back and hands the notice to the page.
  notify: notice => ipcRenderer.invoke("notice:show", notice),
  onNoticeOpen: listener => {
    const receive = (_event, notice) => listener(notice)
    ipcRenderer.on("notice:open", receive)
    return () => ipcRenderer.removeListener("notice:open", receive)
  },
  // The call or the recording the page holds, mirrored to the shell for its floating bar; the bar's controls come back
  // the same road, and the bar's own page reports its pill's size, the window's whole shape.
  mediaSession: mirror => ipcRenderer.send("media:session", mirror),
  onMediaSession: listener => {
    const receive = (_event, mirror) => listener(mirror)
    ipcRenderer.on("media:session", receive)
    return () => ipcRenderer.removeListener("media:session", receive)
  },
  mediaControl: action => ipcRenderer.send("media:control", action),
  onMediaControl: listener => {
    const receive = (_event, action) => listener(action)
    ipcRenderer.on("media:control", receive)
    return () => ipcRenderer.removeListener("media:control", receive)
  },
  miniBarReady: () => ipcRenderer.send("minibar:ready"),
  miniBarSize: size => ipcRenderer.send("minibar:size", size),
  // Whether the person can see the page is the shell's word, not the page's: the window may be hidden behind the tray.
  attention: () => ipcRenderer.invoke("attention:get"),
  onAttention: listener => {
    const receive = (_event, present) => listener(present === true)
    ipcRenderer.on("desktop:attention", receive)
    return () => ipcRenderer.removeListener("desktop:attention", receive)
  },
  paneHost: (guestId, wireUrl) => ipcRenderer.invoke("pane:host", guestId, wireUrl),
  paneRelease: (wireUrl) => ipcRenderer.invoke("pane:release", wireUrl),
})
