// Deploy: mirror the final win-unpacked into C:\Berry through the
// WSL mount. The app runs on Windows only — WSL builds, never launches.
const fs = require("node:fs")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

// Only files previously delivered by this hook may be retired. The target also
// contains installers and operator files; it is never recursively erased.
const mirror = (source, target) => {
  const manifest = path.join(target, ".berry-desktop-files.json")
  const previous = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")) : []
  if (!Array.isArray(previous) || previous.some(file => typeof file !== "string" || file.includes("\\") || file.includes(":") || file.split("/").some(part => !part || part === "." || part === "..") || file === path.basename(manifest))) throw new Error("Invalid Desktop deployment manifest")
  const files = []
  const visit = directory => {
    for (const entry of fs.readdirSync(path.join(source, directory), { withFileTypes: true })) {
      const file = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(file)
      else files.push(file)
    }
  }
  visit("")
  fs.mkdirSync(target, { recursive: true })
  fs.cpSync(source, target, { recursive: true })
  const current = new Set(files)
  for (const file of previous) if (!current.has(file)) {
    try { fs.unlinkSync(path.join(target, file)) }
    catch (error) { if (error.code !== "ENOENT") throw error }
  }
  fs.writeFileSync(manifest, JSON.stringify(files))
}
exports.mirror = mirror

exports.default = async (context) => {
  if (process.platform !== "linux" || context.electronPlatformName !== "win32") return
  const target = "/mnt/c/Berry"
  if (!fs.existsSync("/mnt/c")) {
    console.log("[deploy] no /mnt/c mount — deploy skipped")
    return
  }
  // A running Berry holds locks on its distribution files, so
  // the pack evicts the process first (Windows' own taskkill through the
  // interop). Not-running is taskkill's error and the good case; a lock
  // that still survives fails the copy with its diagnostic below.
  try {
    execFileSync("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", 'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -in @("C:\\Berry\\Berry.exe", "C:\\Berry\\resources\\runtime\\node\\node.exe") } | ForEach-Object { & "$env:SystemRoot\\System32\\taskkill.exe" /PID $_.ProcessId /T /F }'], { stdio: "ignore", timeout: 10000 })
    await new Promise((wake) => setTimeout(wake, 500)) // the dying process releases its locks
  } catch {
    /* A remaining lock is reported by the copy below. */
  }
  const source = context.appOutDir
  try {
    mirror(source, target)
  } catch (error) {
    throw new Error(
      `[deploy] copying to ${target} failed — if a file is locked, Berry is running on Windows: close it and rebuild (${String(error)})`,
    )
  }
  console.log(`[deploy] ${source} -> ${target}`)
}
