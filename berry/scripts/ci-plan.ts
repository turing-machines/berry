import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
import { BuildInputs } from "./build-inputs.ts"
import { BuildArtifacts } from "./build-artifacts.ts"

const artifacts = new BuildArtifacts(process.env.GITHUB_REPOSITORY!, process.env.GITHUB_REPOSITORY_ID!, ".github/workflows/desktop.yml", process.env.GH_TOKEN!)
const inputs = new BuildInputs(resolve(import.meta.dirname, "..")).public()
const targets = [
  { key: "win32-x64", os: "windows-latest", platform: "win32", target: "win", arch: "x64" },
  { key: "linux-x64", os: "ubuntu-latest", platform: "linux", target: "linux", arch: "x64" },
  { key: "darwin-arm64", os: "macos-15", platform: "darwin", target: "mac", arch: "arm64" },
  { key: "darwin-x64", os: "macos-15-intel", platform: "darwin", target: "mac", arch: "x64" },
]
const runtime = await artifacts.find(`berry-runtime-${inputs.runtime}`)
const glass = await artifacts.find(`berry-glass-${inputs.glass}`)
const matrix = []
for (const target of targets) {
  const hash = inputs.desktop[target.key]!
  const artifact = await artifacts.find(`berry-desktop-${target.key}-${hash}`)
  console.log(`${target.key}: ${artifact ? `reuse artifact ${artifact}` : "build"} (${hash})`)
  if (!artifact) matrix.push({ ...target, hash })
}
const values = { runtime: inputs.runtime, glass: inputs.glass, "runtime-id": runtime, "glass-id": glass,
  native: String(matrix.length > 0), matrix: JSON.stringify({ include: matrix }) }
for (const [key, value] of Object.entries(values)) appendFileSync(process.env["GITHUB_OUTPUT"]!, `${key}=${value}\n`)
appendFileSync(process.env["GITHUB_STEP_SUMMARY"]!, `Runtime: \`${inputs.runtime}\` (${runtime ? "reuse" : "build"})\n\nGlass: \`${inputs.glass}\` (${glass ? "reuse" : "build"})\n\nNative builds required: ${matrix.map(item => item.key).join(", ") || "none"}. Exact successful main artifacts are reused; expired/missing artifacts are rebuilt.\n`)
