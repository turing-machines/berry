import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
import { BuildInputs } from "./build-inputs.ts"
import { parseJson } from "../utils/parse-json.cjs"

const repository = process.env["GITHUB_REPOSITORY"]!
const headers = { authorization: `Bearer ${process.env["GH_TOKEN"]}`, accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }
const api = async <T>(path: string): Promise<T> => {
  const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, { headers, signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error(`Artifact discovery failed (${response.status})`)
  return parseJson(await response.text()) as T
}
const inputs = new BuildInputs(resolve(import.meta.dirname, "..")).public()
const find = async (name: string): Promise<string> => {
  const data = await api<{ artifacts: { id: number; name: string; expired: boolean; workflow_run?: { id: number; head_branch: string; head_repository_id: number } }[] }>(`actions/artifacts?name=${name}&per_page=100`)
  for (const artifact of data.artifacts) {
    if (artifact.name !== name || artifact.expired || artifact.workflow_run?.head_branch !== "main"
      || String(artifact.workflow_run?.head_repository_id) !== process.env["GITHUB_REPOSITORY_ID"]) continue
    const run = await api<{ event: string; path: string }>(`actions/runs/${artifact.workflow_run.id}`)
    // Publication follows verification/build in this trusted main workflow.
    // A different platform's failure cannot invalidate this completed artifact.
    if (run.event === "push" && run.path === ".github/workflows/desktop.yml") return String(artifact.id)
  }
  return ""
}
const targets = [
  { key: "win32-x64", os: "windows-latest", platform: "win32", target: "win", arch: "x64" },
  { key: "linux-x64", os: "ubuntu-latest", platform: "linux", target: "linux", arch: "x64" },
  { key: "darwin-arm64", os: "macos-15", platform: "darwin", target: "mac", arch: "arm64" },
  { key: "darwin-x64", os: "macos-15-intel", platform: "darwin", target: "mac", arch: "x64" },
]
const runtime = await find(`berry-runtime-${inputs.runtime}`)
const glass = await find(`berry-glass-${inputs.glass}`)
const matrix = []
for (const target of targets) {
  const hash = inputs.desktop[target.key]!
  const artifact = await find(`berry-desktop-${target.key}-${hash}`)
  console.log(`${target.key}: ${artifact ? `reuse artifact ${artifact}` : "build"} (${hash})`)
  if (!artifact) matrix.push({ ...target, hash })
}
const values = { runtime: inputs.runtime, glass: inputs.glass, "runtime-id": runtime, "glass-id": glass,
  native: String(matrix.length > 0), matrix: JSON.stringify({ include: matrix }) }
for (const [key, value] of Object.entries(values)) appendFileSync(process.env["GITHUB_OUTPUT"]!, `${key}=${value}\n`)
appendFileSync(process.env["GITHUB_STEP_SUMMARY"]!, `Runtime: \`${inputs.runtime}\` (${runtime ? "reuse" : "build"})\n\nGlass: \`${inputs.glass}\` (${glass ? "reuse" : "build"})\n\nNative builds required: ${matrix.map(item => item.key).join(", ") || "none"}. Exact successful main artifacts are reused; expired/missing artifacts are rebuilt.\n`)
