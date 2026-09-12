const fs = require("node:fs")
const path = require("node:path")

exports.default = async event => {
  if (event.target?.name !== "nsis" || !event.file.endsWith(".exe")) return
  const target = process.platform === "win32" ? "C:\\Berry" : "/mnt/c/Berry"
  if (!fs.existsSync(target)) return
  const file = path.join(target, path.basename(event.file))
  fs.copyFileSync(event.file, file)
  console.log(`[installer] ${file}`)
}
