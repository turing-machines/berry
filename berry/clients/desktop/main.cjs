// The desktop shell: hosts the exported universal web client — nothing
// more. One codebase serves web, mobile and this window; the shell only
// gives it a native frame and a clean origin.
const { app, BrowserWindow, net, protocol, shell } = require("electron")
const path = require("node:path")
const { pathToFileURL } = require("node:url")

// berry://app is an origin no web page can bear, so the server's door can
// grant it structurally instead of by list.
protocol.registerSchemesAsPrivileged([
  { scheme: "berry", privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

const RENDERER = path.join(__dirname, "renderer")

app.whenReady().then(() => {
  protocol.handle("berry", (request) => {
    const url = new URL(request.url)
    const file = url.pathname === "/" || url.pathname === "" ? "/index.html" : decodeURIComponent(url.pathname)
    return net.fetch(pathToFileURL(path.join(RENDERER, file)).toString())
  })
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: "deny" }
  })
  void win.loadURL("berry://app/index.html")
})

app.on("window-all-closed", () => app.quit())
