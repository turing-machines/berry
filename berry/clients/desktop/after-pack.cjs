// Deploy: mirror the final, signed win-unpacked into C:\Berry through the
// WSL mount. The app runs on Windows only — WSL builds, never launches.
const fs = require("node:fs")
const { execFileSync } = require("node:child_process")

exports.default = async (context) => {
  if (process.platform !== "linux" || context.electronPlatformName !== "win32") return
  const target = "/mnt/c/Berry"
  if (!fs.existsSync("/mnt/c")) {
    console.log("[deploy] no /mnt/c mount — deploy skipped")
    return
  }
  // The deploy owns the target: a running Berry holds locks under it, so
  // the pack evicts the process first (Windows' own taskkill through the
  // interop). Not-running is taskkill's error and the good case; a lock
  // that still survives fails the copy with its diagnostic below.
  try {
    execFileSync("/mnt/c/Windows/System32/taskkill.exe", ["/IM", "Berry.exe", "/T", "/F"], { stdio: "ignore" })
    console.log("[deploy] Berry.exe was running — killed for the deploy")
    await new Promise((wake) => setTimeout(wake, 500)) // the dying process releases its locks
  } catch {
    /* nothing to evict */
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
