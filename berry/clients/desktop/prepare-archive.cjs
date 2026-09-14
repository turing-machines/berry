const fs = require("node:fs")
const path = require("node:path")
const { createHash } = require("node:crypto")
const { execFileSync } = require("node:child_process")

// Official 7-Zip 26.03 artifacts; pins come from the publisher's release digests.
const artifacts = {
  "win32-x64": ["x64.exe", "0859c524b8a63551848f0c246abddcb1d0b7b656b0fbfe879f8d85e61a9e6edd"],
  "win32-arm64": ["arm64.exe", "e22ce71c11dcf503c448fe51e56f41830eb4e1344fa5c7731ae63bce533a8e8e"],
  "linux-x64": ["linux-x64.tar.xz", "dc99eff5008f1ab79bd7084c68513701547a808a89502bf4133683535ab3c695"],
  "linux-arm64": ["linux-arm64.tar.xz", "2389ba20e4d8295e8709c20b6263b69bd1ec4972fe38a04ad7a1badbf595b996"],
  "darwin-x64": ["mac.tar.xz", "5ca87677072c59f5602e5c49baa27d4694bacd2259b4e507f0094249d4281480"],
  "darwin-arm64": ["mac.tar.xz", "5ca87677072c59f5602e5c49baa27d4694bacd2259b4e507f0094249d4281480"],
}

async function prepareArchive(platform, arch, output) {
  const artifact = artifacts[`${platform}-${arch}`]
  if (!artifact) throw new Error("Unsupported archive tool target")
  const [suffix, digest] = artifact
  const cache = path.join(__dirname, ".cache", "archive")
  fs.mkdirSync(cache, { recursive: true })
  const file = path.join(cache, `7z2603-${suffix}`)
  if (!fs.existsSync(file)) {
    const response = await fetch(`https://github.com/ip7z/7zip/releases/download/26.03/7z2603-${suffix}`, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`Archive tool download failed (${response.status})`)
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  if (createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== digest) throw new Error("Archive tool checksum mismatch")
  // The build SDK bootstraps extraction. Only the current, pinned vendor tool ships.
  const bootstrap = await require("app-builder-lib/out/toolsets/7zip.js").getPath7za()
  const scratch = fs.mkdtempSync(path.join(cache, "extract-"))
  const extract = archive => execFileSync(bootstrap, ["x", "-y", "-bd", "-bso0", `-o${scratch}`, archive], { timeout: 60_000, windowsHide: true })
  try {
    extract(file)
    if (suffix.endsWith(".tar.xz")) extract(path.join(scratch, `7z2603-${suffix.slice(0, -3)}`))
    fs.mkdirSync(output, { recursive: true })
    for (const name of platform === "win32" ? ["7z.exe", "7z.dll", "License.txt"] : ["7zz", "License.txt"]) {
      fs.copyFileSync(path.join(scratch, name), path.join(output, name))
    }
    if (platform !== "win32") fs.chmodSync(path.join(output, "7zz"), 0o755)
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
}
if (require.main === module) void prepareArchive(...process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { prepareArchive }
