// The cross-platform launcher: bundle, then start Electron — one
// road on Linux/WSL, macOS and Windows (shell-syntax env defaults
// died in cmd/powershell; a node launcher has no dialect). The
// defaults suit the dev stack on either side of a WSL boundary:
// Windows reaches WSL services via localhost forwarding, so the same
// two addresses work from both worlds. `--smoke` runs the witness
// boot instead.
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { dirname } from "node:path"
import { buildShell } from "./build.mjs"

const here = dirname(fileURLToPath(import.meta.url))
await buildShell()

const smoke = process.argv.includes("--smoke")
const env = { ...process.env }
if (smoke) {
  env.BERRY_SMOKE = "1"
} else {
  env.BERRY_APP_URL ??= "http://localhost:8081"
  env.BERRY_URL ??= "http://localhost:4400"
}

const electron = (await import("electron")).default
const child = spawn(String(electron), [...(smoke ? ["--no-sandbox"] : []), "."], { cwd: here, stdio: "inherit", env })
child.on("exit", (code) => process.exit(code ?? 0))
