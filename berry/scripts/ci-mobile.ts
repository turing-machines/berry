import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
import { BuildInputs } from "./build-inputs.ts"
import { parseJson } from "../utils/parse-json.cjs"

const inputs = new BuildInputs(resolve(import.meta.dirname, "..")).mobile()
const api = async <T>(path: string): Promise<T> => {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Mobile artifact discovery failed (${response.status})`)
  return parseJson(await response.text()) as T
}
for (const platform of ["android", "ios"] as const) {
  const name = `berry-mobile-${platform}-${inputs[platform]}`
  const found = await api<{ artifacts: { name: string; expired: boolean; workflow_run?: { id: number; head_branch: string; head_repository_id: number } }[] }>(`actions/artifacts?name=${name}&per_page=100`)
  let reuse = false
  for (const artifact of found.artifacts) {
    if (artifact.expired || artifact.name !== name || artifact.workflow_run?.head_branch !== "main" || String(artifact.workflow_run.head_repository_id) !== process.env.GITHUB_REPOSITORY_ID) continue
    const run = await api<{ event: string; path: string }>(`actions/runs/${artifact.workflow_run.id}`)
    if (run.event === "push" && run.path === ".github/workflows/mobile.yml") { reuse = true; break }
  }
  appendFileSync(process.env.GITHUB_OUTPUT!, `${platform}=${!reuse}\n${platform}-hash=${inputs[platform]}\n`)
  console.log(`${platform}: ${reuse ? "reuse existing artifact" : "build"} (${inputs[platform]})`)
}
