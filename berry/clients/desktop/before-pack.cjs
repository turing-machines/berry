const fs = require("node:fs")
const path = require("node:path")
const { Arch } = require("builder-util")

exports.default = async context => {
  const target = JSON.parse(fs.readFileSync(path.join(__dirname, "runtime", "target.json"), "utf8"))
  if (target.platform !== context.electronPlatformName || target.arch !== Arch[context.arch]) {
    throw new Error("Prepare the Desktop runtime for this exact OS and architecture before packaging")
  }
  if (!fs.existsSync(path.join(__dirname, "runtime", "dist", "composition", "runtime-probe.js"))) throw new Error("Prepare a runtime with compatibility inspection before packaging")
  fs.writeFileSync(path.join(__dirname, "runtime", "release.json"), JSON.stringify({ version: context.packager.appInfo.version, platform: target.platform, arch: target.arch }))
}
