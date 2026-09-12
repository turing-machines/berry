// Deploy: mirror the final win-unpacked into C:\Berry\dev through the
// WSL mount. The app runs on Windows only — WSL builds, never launches.
const fs = require("node:fs")
const { execFileSync } = require("node:child_process")

exports.default = async (context) => {
  if (process.platform !== "linux" || context.electronPlatformName !== "win32") return
  const target = "/mnt/c/Berry/dev"
  if (!fs.existsSync("/mnt/c")) {
    console.log("[deploy] no /mnt/c mount — deploy skipped")
    return
  }
  // The deploy owns the target: a running Berry holds locks under it, so
  // the pack evicts the process first (Windows' own taskkill through the
  // interop). Not-running is taskkill's error and the good case; a lock
  // that still survives fails the copy with its diagnostic below.
  try {
    execFileSync("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", 'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq "C:\\Berry\\dev\\Berry.exe" } | ForEach-Object { & "$env:SystemRoot\\System32\\taskkill.exe" /PID $_.ProcessId /T /F }'], { stdio: "ignore", timeout: 10000 })
    await new Promise((wake) => setTimeout(wake, 500)) // the dying process releases its locks
  } catch {
    /* A remaining lock is reported by the copy below. */
  }
  const source = context.appOutDir
  try {
    fs.rmSync(target, { recursive: true, force: true })
    fs.cpSync(source, target, { recursive: true })
  } catch (error) {
    throw new Error(
      `[deploy] copying to ${target} failed — if a file is locked, Berry is running on Windows: close it and rebuild (${String(error)})`,
    )
  }
  console.log(`[deploy] ${source} -> ${target}`)
}
