const { join, resolve } = require("node:path")
const { pathToFileURL } = require("node:url")
const { rmSync } = require("node:fs")

async function main() {
  const [directory, destination, root, extra] = process.argv.slice(2)
  if (!directory || !destination || !root || extra || [directory, destination, root].some(path => resolve(path) !== path)) throw new Error("Export requires absolute local paths")
  const { MachineCheckpoint, CheckpointArchive } = await import(pathToFileURL(join(__dirname, "dist", "public.js")).href)
  const signal = AbortSignal.timeout(270_000)
  try {
    const checkpoint = new MachineCheckpoint({ bytes: 16 * 1024 ** 3, entries: 100_000, excludeWorkspace: [".berry-browser"] })
    const receipt = await checkpoint.capture(join(directory, "state"), join(directory, "workspace"), join(root, "checkpoint"), signal)
    await new CheckpointArchive().write(join(root, "checkpoint"), receipt, destination, signal)
    console.log(JSON.stringify(receipt))
  } finally { rmSync(root, { recursive: true, force: true }) }
}
main().catch(() => { console.error("Local export did not complete. Source data is preserved."); process.exitCode = 1 })
