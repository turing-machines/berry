const fs = require("node:fs")
const path = require("node:path")
const { build, Platform, Arch } = require("electron-builder")

/** Release authority is supplied to CI; it is never embedded in Desktop. */
async function release(version, arch = process.arch) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? "") || !["x64", "arm64"].includes(arch)) throw new Error("Pass a stable release version and x64 or arm64")
  const origin = new URL(process.env.BERRY_ACCOUNT_ORIGIN ?? "")
  if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw new Error("BERRY_ACCOUNT_ORIGIN must be an HTTPS origin")
  if (process.platform !== "linux" && !(process.env.CSC_LINK || (process.platform === "win32" && process.env.WIN_CSC_LINK))) throw new Error("A signing certificate is required for release updates")
  if (process.platform === "win32" && !process.env.BERRY_PUBLISHER_NAME) throw new Error("BERRY_PUBLISHER_NAME must match the Windows signing certificate")
  const file = path.join(__dirname, "distribution.json")
  const previous = fs.readFileSync(file)
  try {
    fs.writeFileSync(file, JSON.stringify({ accountOrigin: origin.origin, updatesEnabled: true }))
    return await build({ projectDir: __dirname, targets: Platform.current().createTarget(undefined, Arch[arch]), publish: "never", config: {
      extends: path.join(__dirname, "electron-builder.yml"),
      extraMetadata: { version }, forceCodeSigning: process.platform !== "linux",
      publish: { provider: "github", owner: "turing-machines", repo: "berry", channel: `latest-${arch}` },
      afterSign: null, artifactBuildCompleted: null,
      ...(process.platform === "win32" ? { win: { publisherName: process.env.BERRY_PUBLISHER_NAME } } : {}),
      ...(process.platform === "darwin" ? { mac: { notarize: true } } : {}),
    } })
  } finally { fs.writeFileSync(file, previous) }
}
if (require.main === module) void release(process.argv[2], process.argv[3]).catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { release }
