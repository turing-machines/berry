// Deploy: mirror the freshly packed win-unpacked into C:\Berry through the
// WSL mount. The app runs on Windows only — WSL builds, never launches.
const fs = require("node:fs")

exports.default = async (context) => {
  if (process.platform !== "linux") return
  const target = "/mnt/c/Berry"
  if (!fs.existsSync("/mnt/c")) {
    console.log("[deploy] no /mnt/c mount — deploy skipped")
    return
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
