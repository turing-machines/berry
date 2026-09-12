import { readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { parseJson } from "../utils/parse-json.cjs"

const root = join(import.meta.dirname, "..")
const runtime = join(root, "clients", "desktop", "runtime")
const target = parseJson(readFileSync(join(runtime, "target.json"), "utf8")) as { platform: string }
if (target.platform !== process.platform) throw new Error("Desktop acceptance must execute on the target operating system")
const executable = join(runtime, "node", ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]))
const result = spawnSync(executable, ["--test", "tests/native-computer.test.ts", "tests/desktop-settings.test.ts", "tests/desktop-runtime.integration.ts"], {
  cwd: root, stdio: "inherit", windowsHide: true,
  env: { ...process.env, BERRY_NODE: executable }, timeout: 120_000,
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
