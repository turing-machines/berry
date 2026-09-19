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

const POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
/** Ends every Windows process whose program lives under the directory, the shell and the runtime's node alike, and
 * waits for them to be gone; answers how many are still there. */
const evict = async directory => {
  const running = `@(Get-Process | Where-Object { $_.Path -like '${directory}\\*' })`
  for (let round = 0; round < 10; round++) {
    let found, left
    try {
      [found, left] = execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", `$found = ${running}; $found | Stop-Process -Force -ErrorAction SilentlyContinue; if ($found.Count) { Start-Sleep -Milliseconds 700 }; "$($found.Count) $(${running}.Count)"`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000 }).trim().split(" ").map(Number)
    } catch { return 0 } // No PowerShell to ask: the copy's own lock says what holds.
    if (found > 0) console.log(`[deploy] ended ${found} running Berry process(es)`)
    if (left === 0) return 0
  }
  return 1
}

exports.default = async (context) => {
  if (process.platform !== "linux" || context.electronPlatformName !== "win32") return
  const target = "/mnt/c/Berry"
  if (!fs.existsSync("/mnt/c")) {
    console.log("[deploy] no /mnt/c mount — deploy skipped")
    return
  }
  // A running Berry holds locks on its distribution files, and so does the runtime's node beside it, so the deploy
  // ends whatever runs out of the mirror and takes the copy only once nothing does. One taskkill and half a second
  // was not that: a shell still letting go, or one the person opened again meanwhile, failed the copy and left the
  // mirror half new (2026-09-19). A lock met during the copy is answered the same way, a few times over.
  const source = context.appOutDir
  let failure
  for (let attempt = 0; attempt < 5; attempt++) {
    const left = await evict("C:\\Berry")
    if (left > 0) { failure = new Error(`${left} process(es) out of C:\\Berry would not end`); continue }
    try { mirror(source, target); failure = undefined; break }
    catch (error) {
      if (!["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error
      failure = error
      console.log(`[deploy] ${path.basename(String(error.path ?? "a file"))} is locked; ending Berry again (attempt ${attempt + 1})`)
    }
  }
  if (failure) throw new Error(`[deploy] copying to ${target} failed: something on Windows other than Berry holds its files (${String(failure)})`)
  console.log(`[deploy] ${source} -> ${target}`)
}
