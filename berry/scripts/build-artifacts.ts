import { parseJson } from "../utils/parse-json.cjs"

/** Reuse only completed artifacts published by this repository's main push workflow. */
export class BuildArtifacts {
  readonly #repository: string
  readonly #repositoryId: string
  readonly #workflow: string
  readonly #headers: Record<string, string>
  constructor(repository: string, repositoryId: string, workflow: string, token: string) {
    this.#repository = repository
    this.#repositoryId = repositoryId
    this.#workflow = workflow
    this.#headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }
  }
  async find(name: string): Promise<string> {
    const data = await this.#api<{ artifacts: { id: number; name: string; expired: boolean; workflow_run?: { id: number; head_branch: string; head_repository_id: number } }[] }>(`actions/artifacts?name=${name}&per_page=100`)
    for (const artifact of data.artifacts) {
      if (artifact.name !== name || artifact.expired || artifact.workflow_run?.head_branch !== "main"
        || String(artifact.workflow_run.head_repository_id) !== this.#repositoryId) continue
      const run = await this.#api<{ event: string; path: string }>(`actions/runs/${artifact.workflow_run.id}`)
      // A different platform's failure cannot invalidate this completed artifact.
      if (run.event === "push" && run.path === this.#workflow) return String(artifact.id)
    }
    return ""
  }
  async #api<T>(path: string): Promise<T> {
    const response = await fetch(`https://api.github.com/repos/${this.#repository}/${path}`, { headers: this.#headers, signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error(`Artifact discovery failed (${response.status})`)
    return parseJson(await response.text()) as T
  }
}
