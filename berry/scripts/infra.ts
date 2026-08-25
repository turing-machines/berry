import { spawnSync } from "node:child_process"
import type { SpawnSyncReturns } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const MANIFEST = join(ROOT, "infra", "docker-compose.yml")
const DEFAULT_URL = "http://127.0.0.1:8600/embed"
const SERVICE = "berry-embed"

const say = (message: string): void => void process.stderr.write(`  infra: ${message}\n`)
const answer = (url: string): void => void process.stdout.write(url)

const probe = async (url: string, timeout = 2_000): Promise<boolean> => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(timeout) })).ok
  } catch {
    return false
  }
}

const docker = (args: readonly string[]): SpawnSyncReturns<string> => spawnSync("docker", args, { encoding: "utf8" })

const status = (): string | undefined => {
  const inspected = docker(["inspect", SERVICE, "--format", "{{.State.Status}}"])
  return inspected.status === 0 ? inspected.stdout.trim() : undefined
}

const recentLog = (since: string): string => {
  const held = docker(["logs", "--since", since, SERVICE])
  return `${held.stdout ?? ""}${held.stderr ?? ""}`.replace(/\u001b\[[0-9;]*m/g, "").trim()
}

const composeUp = (): boolean => {
  const held = docker(["compose", "-f", MANIFEST, "up", "-d"])
  if (held.status === 0) return true
  say("docker compose failed; the index keeps its configured vector space and will catch up when the service recovers")
  const tail = (held.stderr ?? "").trim().split("\n").slice(-2).join(" | ")
  if (tail !== "") say(tail)
  return false
}

const run = async (): Promise<void> => {
  const preset = process.env["BERRY_EMBED_URL"]
  if (preset === "") {
    say("BERRY_EMBED_URL is empty; using the deterministic trigram projector")
    return
  }
  const url = preset ?? DEFAULT_URL
  const health = url.replace(/\/embed\/?$/, "/health")
  const info = url.replace(/\/embed\/?$/, "/info")
  if (await probe(health)) {
    say(`embedder ready at ${health}`)
    return answer(url)
  }

  const local = new URL(DEFAULT_URL)
  const configured = new URL(url)
  if (!["127.0.0.1", "localhost"].includes(configured.hostname) || configured.port !== local.port) {
    say(`external embedder is not ready at ${health}; it remains authoritative and will be retried by the indexer`)
    return answer(url)
  }
  if (docker(["version", "--format", "{{.Server.Version}}"]).status !== 0) {
    say("docker is unavailable; using the deterministic trigram projector")
    return
  }

  const standing = status()
  if (standing === "running") {
    if (await probe(info)) {
      say("embedder is alive and busy; the machine can start while indexing catches up")
      return answer(url)
    }
    if (recentLog("300s") !== "") {
      say("embedder is warming; leaving the live container untouched")
      return answer(url)
    }
    say("embedder is wedged: no health, liveness, or recent startup progress; restarting")
    docker(["restart", SERVICE])
  } else {
    say(`embedder is ${standing ?? "absent"}; raising infra/docker-compose.yml`)
    if (!composeUp()) return answer(url)
  }

  for (let waited = 0; waited < 60_000; waited += 2_000) {
    if (await probe(health)) {
      say("embedder is ready")
      return answer(url)
    }
    const held = status()
    if (held !== undefined && ["exited", "dead"].includes(held)) {
      const lines = recentLog("300s").split("\n").map((line) => line.trim()).filter(Boolean)
      const cause = lines.find((line) => /error/i.test(line)) ?? lines.at(-1)
      say(`${SERVICE} is ${held}${cause === undefined ? "" : `: ${cause.slice(0, 160)}`}`)
      say("starting the machine without waiting; fix the container and the indexer will retry")
      return answer(url)
    }
    if (waited > 0 && waited % 10_000 === 0) say(`embedder still warming (${waited / 1_000}s)`)
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }
  say("embedder is still warming after 60s; the indexer will catch up when it becomes ready")
  return answer(url)
}

run().catch((error: unknown) => {
  say(`preflight failed: ${error instanceof Error ? error.message : String(error)}; using the deterministic trigram projector`)
})
