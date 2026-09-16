import { cpSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { createHash } from "node:crypto"
import { parseJson } from "../utils/parse-json.cjs"

const root = join(import.meta.dirname, "..")
const platform = process.argv[2] ?? process.platform
const arch = process.argv[3] ?? process.arch
if (!["win32", "darwin", "linux"].includes(platform) || !["x64", "arm64"].includes(arch)) throw new Error("Unsupported Desktop distribution target")
const run = (executable: string, args: string[], cwd: string): void => {
  const result = spawnSync(executable, args, { cwd, stdio: "inherit", windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error("Desktop runtime preparation failed")
}
const prepared = process.env["BERRY_RUNTIME_PACKAGE"]
const source = prepared ?? root
if (prepared) {
  const package_ = parseJson(readFileSync(join(prepared, "package.json"), "utf8")) as { name?: string }
  if (package_.name !== "berry-machine" || !existsSync(join(prepared, "dist", "public.js"))) throw new Error("Prepared runtime is not a built Berry package")
} else run(process.execPath, [join(root, "scripts", "build.ts")], root)
const runtime = join(root, "clients", "desktop", "runtime")
rmSync(runtime, { recursive: true, force: true })
mkdirSync(runtime, { recursive: true })
for (const file of ["package.json", "package-lock.json", "dist"]) cpSync(join(source, file), join(runtime, file), { recursive: true })
cpSync(join(root, "clients", "desktop", "runtime-child.cjs"), join(runtime, "runtime-child.cjs"))
cpSync(join(root, "clients", "desktop", "export-worker.cjs"), join(runtime, "export-worker.cjs"))
run(process.execPath, [join(root, "clients", "desktop", "prepare-archive.cjs"), platform, arch, join(runtime, "archive")], root)
const require = createRequire(import.meta.url)
const npm = process.env["npm_execpath"] ?? require.resolve("npm/bin/npm-cli.js")
// Runtime tools use their module entrypoints. Host-generated .bin links are not
// portable when preparing a distribution for another operating system.
run(process.execPath, [npm, "ci", "--omit=dev", "--ignore-scripts", "--bin-links=false", "--no-audit", "--no-fund"], runtime)
// The vendor package carries Windows/macOS binaries; Linux builds its native PTY for the distribution host.
if (platform === "linux") {
  if (process.platform !== platform || process.arch !== arch) throw new Error("Linux PTY packaging requires a matching Linux build host")
  run(process.execPath, [npm, "rebuild", "node-pty"], runtime)
}
run(process.execPath, [join(runtime, "dist", "vendor", "genai.cjs"), runtime], runtime)

// The same vendor Node distribution executes the backend and installed tools.
// Users do not need Node, npm, a dev checkout, WSL or Docker on their computer.
const version = "24.13.1"
const name = `node-v${version}-${platform === "win32" ? "win" : platform}-${arch}`
const archive = `${name}.${platform === "win32" ? "zip" : "tar.gz"}`
const cache = join(root, "clients", "desktop", ".cache", "node")
mkdirSync(cache, { recursive: true })
const download = async (name: string): Promise<Buffer> => {
  const response = await fetch(`https://nodejs.org/dist/v${version}/${name}`, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`Node distribution download failed (${response.status})`)
  return Buffer.from(await response.arrayBuffer())
}
const sums = await download("SHASUMS256.txt")
const expected = sums.toString("utf8").split("\n").map(line => line.trim().split(/\s+/)).find(line => line[1] === archive)?.[0]
if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error("Node distribution checksum is absent")
const file = join(cache, archive)
if (!existsSync(file)) writeFileSync(file, await download(archive))
if (createHash("sha256").update(readFileSync(file)).digest("hex") !== expected) throw new Error("Node distribution checksum mismatch")
const extracted = join(cache, name)
rmSync(extracted, { recursive: true, force: true })
if (platform === "win32") {
  if (process.platform === "win32") run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${file.replace(/'/g, "''")}' -DestinationPath '${cache.replace(/'/g, "''")}' -Force`], root)
  else run("unzip", ["-q", file, "-d", cache], root)
} else run("tar", ["-xzf", file, "-C", cache], root)
cpSync(extracted, join(runtime, "node"), { recursive: true })
writeFileSync(join(runtime, "target.json"), JSON.stringify({ platform, arch, node: version, archiveSha256: expected }))
