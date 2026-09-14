import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
import { BuildInputs } from "./build-inputs.ts"
import { BuildArtifacts } from "./build-artifacts.ts"

const inputs = new BuildInputs(resolve(import.meta.dirname, "..")).mobile()
const artifacts = new BuildArtifacts(process.env.GITHUB_REPOSITORY!, process.env.GITHUB_REPOSITORY_ID!, ".github/workflows/mobile.yml", process.env.GH_TOKEN!)
for (const platform of ["android", "ios"] as const) {
  const name = `berry-mobile-${platform}-${inputs[platform]}`
  const reuse = await artifacts.find(name)
  appendFileSync(process.env.GITHUB_OUTPUT!, `${platform}=${!reuse}\n${platform}-hash=${inputs[platform]}\n`)
  console.log(`${platform}: ${reuse ? "reuse existing artifact" : "build"} (${inputs[platform]})`)
}
