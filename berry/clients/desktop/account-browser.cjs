const { accessSync, constants } = require("node:fs")
const { spawn, execFile } = require("node:child_process")
const path = require("node:path")

// Use the installed browser's own profile and security UI. An embedded user agent
// or a fresh automation profile cannot stand in for the user's Google session.
function browserCandidates(platform, env) {
  if (platform === "win32") return [env.LOCALAPPDATA, env.PROGRAMFILES, env["PROGRAMFILES(X86)"]]
    .filter(Boolean).map(root => path.win32.join(root, "Google/Chrome/Application/chrome.exe"))
  if (platform === "darwin") return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...(env.HOME ? [path.join(env.HOME, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")] : [])]
  return ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]
    .flatMap(name => (env.PATH ?? "").split(path.delimiter).filter(Boolean).map(root => path.resolve(root, name)))
}

function openAccountBrowser(url, signal, fallback) {
  signal.throwIfAborted()
  const executable = browserCandidates(process.platform, process.env).find(file => {
    try { accessSync(file, constants.X_OK); return true } catch { return false }
  })
  if (!executable) {
    if (fallback) return fallback(url)
    throw new Error("Install Google Chrome to sign in in a browser window, or continue with email.")
  }
  if (process.platform === "win32") {
    // PowerShell reads the physical filesystem, not Electron's ASAR overlay.
    const helper = path.join(__dirname, "account-browser.ps1").replace(/([/\\])app\.asar([/\\])/, "$1app.asar.unpacked$2")
    return new Promise((_, reject) => {
      // The helper watches a window handle, not the short-lived Chrome launcher
      // process. Closing that window ends the attempt without waiting three minutes.
      execFile(path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper, "-Browser", executable, "-Url", url],
        { windowsHide: true, signal, timeout: 185000, maxBuffer: 8192 },
        error => reject(new Error(signal.aborted ? "Sign-in cancelled" : error ? "Could not open the sign-in window. Try again or continue with email." : "Sign-in window closed. Try again or continue with email.")))
    })
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ["--new-window", "--window-size=520,720", url], { detached: true, stdio: "ignore" })
    child.once("error", reject)
    child.once("spawn", () => { child.unref(); resolve() })
  })
}

module.exports = { openAccountBrowser, browserCandidates }
