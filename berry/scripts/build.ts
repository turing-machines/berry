import { cpSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { createRequire } from "node:module"
import { spawnSync } from "node:child_process"

const root = join(import.meta.dirname, "..")
const output = join(root, "dist")
const prepare = spawnSync(process.execPath, [join(root, "scripts/vendor/genai.cjs"), root], { stdio: "inherit" })
if (prepare.status !== 0) process.exit(prepare.status ?? 1)
rmSync(output, { recursive: true, force: true })
const result = spawnSync(process.execPath, [createRequire(import.meta.url).resolve("typescript/bin/tsc"), "-p", "tsconfig.build.json"], { cwd: root, stdio: "inherit" })
if (result.error !== undefined) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
// Runtime assets keep their relative paths in source and in the installed package.
cpSync(join(root, "catalog"), join(output, "catalog"), { recursive: true })
cpSync(join(root, "programs"), join(output, "programs"), { recursive: true })
cpSync(join(root, "adapters", "resources", "linux-disk.py"), join(output, "adapters", "resources", "linux-disk.py"))
cpSync(join(root, "adapters", "browser", "page-protocol.cjs"), join(output, "adapters", "browser", "page-protocol.cjs"))
cpSync(join(root, "scripts", "vendor"), join(output, "vendor"), { recursive: true })
cpSync(join(root, "seed"), join(output, "seed"), { recursive: true, filter: source => !source.endsWith(".ts") })
mkdirSync(join(output, "utils"), { recursive: true })
for (const file of readdirSync(join(root, "utils"))) {
  if (file.endsWith(".cjs") || file.endsWith(".d.cts")) cpSync(join(root, "utils", file), join(output, "utils", file))
}
