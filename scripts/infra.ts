import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * The infra preflight — the machine leans on services declared in
 * infra/docker-compose.yml, checked by health and raised only when
 * absent, so an already-running provider (whoever owns it) is reused,
 * never fought over. The verdict is ONE line on stdout: the embed URL
 * recall should use, or nothing for the built-in trigram card; every
 * word of narration rides stderr, so `BERRY_EMBED_URL=$(node
 * scripts/infra.ts)` composes in the dev script. The card decision
 * follows CAPABILITY, never weather: a box without docker settles on
 * trigram (one stable identity, the sidecar never thrashes), while a
 * present-but-warming embedder keeps the TEI identity and recall
 * catches up on its own — flip-flopping cards would wipe and rebuild
 * the index on every flip (§21 Recall: the sidecar's scope is the
 * card).
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const MANIFEST = join(ROOT, "infra", "docker-compose.yml")
const DEFAULT_URL = "http://127.0.0.1:8600/embed"

const say = (line: string): void => void process.stderr.write(`  infra: ${line}\n`)
const verdict = (url: string): void => void process.stdout.write(url)

/** Two probes, two questions. READINESS is /health — but TEI routes it
 * through the inference queue, so a busy embedder times it out BY
 * DESIGN. LIVENESS is /info: metadata off the router thread, answering
 * in milliseconds even under full load. Only both silent says the
 * process itself is stuck. */
const probe = async (url: string, ms = 2000): Promise<boolean> => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(ms) })).ok
  } catch {
    return false
  }
}

type Service = Readonly<{ name: string; status: string }>

/** Every state of the manifest's containers, one docker walk — the
 * diagnosis reads it, never guesses from the health probe alone. */
const services = (): readonly Service[] => {
  const listed = spawnSync("docker", ["compose", "-f", MANIFEST, "ps", "-aq"], { encoding: "utf8" })
  if (listed.status !== 0) return []
  const out: Service[] = []
  for (const id of listed.stdout.trim().split("\n").filter(Boolean)) {
    const inspected = spawnSync("docker", ["inspect", id, "--format", "{{.Name}}\t{{.State.Status}}"], { encoding: "utf8" })
    if (inspected.status !== 0) continue
    const [name, status] = inspected.stdout.trim().split("\t")
    if (name !== undefined && status !== undefined) out.push({ name: name.replace(/^\//, ""), status })
  }
  return out
}

const tailLog = (name: string, args: readonly string[]): string => {
  const log = spawnSync("docker", ["logs", ...args, name], { encoding: "utf8" })
  return `${log.stdout ?? ""}${log.stderr ?? ""}`.replace(/\[[0-9;]*m/g, "").trim()
}

const run = async (): Promise<void> => {
  const preset = process.env["BERRY_EMBED_URL"]
  if (preset === "") {
    say("BERRY_EMBED_URL is explicitly empty — recall runs the built-in trigram card")
    return
  }
  const url = preset ?? DEFAULT_URL
  const health = url.replace(/\/embed\/?$/, "/health")
  const info = url.replace(/\/embed\/?$/, "/info")

  if (await probe(health)) {
    say(`embedder ok at ${health}`)
    return verdict(url)
  }
  // A foreign embedder is the operator's: named, never raised — and the
  // URL stands, so recall waits honestly instead of switching cards.
  // The manifest's own service answers on DEFAULT_URL's port under
  // either loopback spelling — localhost once read as foreign and was
  // never raised. The port derives from DEFAULT_URL: one number, one home.
  if (!new RegExp(`(127\\.0\\.0\\.1|localhost):${new URL(DEFAULT_URL).port}`).test(url)) {
    say(`embedder at ${url} is not answering — it is not this manifest's service, so nothing is raised; recall waits for it`)
    return verdict(url)
  }
  // CAPABILITY decides the card: no docker on the box means the
  // container can never come, so trigram is the stable identity here.
  if (spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8" }).status !== 0) {
    say("docker is unavailable — recall runs the built-in trigram card")
    return
  }

  // Health silence over a RUNNING container has three truths, told
  // apart without ever punishing work: BUSY answers /info in
  // milliseconds while the embed queue grinds; STARTING has no server
  // yet but its log flows (model loading); only WEDGED — no /info, no
  // log line for five minutes — is restarted, because restarting a
  // working container reloads the model and re-grinds the backlog: it
  // manufactures the very outage it claims to heal.
  const running = services().filter((service) => service.status === "running")
  if (running.length > 0) {
    if (await probe(info)) {
      say("embedder is BUSY — alive (/info answers) with a deep embed queue; starting now, recall catches up on its own")
      return verdict(url)
    }
    const quiet: Service[] = []
    for (const service of running) {
      if (tailLog(service.name, ["--since", "300s"]) !== "") {
        say(`${service.name} is starting up (log alive, no server yet) — not touched; recall catches up`)
      } else quiet.push(service)
    }
    if (quiet.length === 0) return verdict(url)
    say(`${quiet.map((service) => service.name).join(", ")}: running, yet no /health, no /info, no log line for 5 minutes — wedged, restarting`)
    for (const service of quiet) spawnSync("docker", ["restart", service.name], { stdio: ["ignore", "pipe", "pipe"] })
  } else {
    say("embedder is down — raising infra/docker-compose.yml")
    const compose = spawnSync("docker", ["compose", "-f", MANIFEST, "up", "-d"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    if (compose.status !== 0) {
      say("docker compose failed — recall waits honestly until the embedder is up")
      if (compose.stderr !== null && compose.stderr !== "") say(compose.stderr.trim().split("\n").slice(-2).join("\n  infra: "))
      return verdict(url)
    }
  }

  // A service that keeps dying after the raise is not warming — it is
  // sick, and waiting on it is lying to the operator (a DNS-broken
  // embedder once ate 60s of every start while "raising"). The wait is
  // for the honest slow path alone: a first pull downloading the model.
  const sick = (): readonly Service[] => services().filter((service) => ["restarting", "exited", "dead"].includes(service.status))
  for (let waited = 0; waited < 60_000; waited += 2000) {
    if (await probe(health)) {
      say("embedder is up")
      return verdict(url)
    }
    const bad = sick()
    if (bad.length > 0) {
      for (const service of bad) {
        const lines = tailLog(service.name, ["--tail", "5"]).split("\n").map((line) => line.trim()).filter(Boolean)
        const cause = lines.find((line) => /error/i.test(line)) ?? lines.at(-1) ?? ""
        say(`${service.name} is ${service.status} — not waiting on it${cause === "" ? "" : ` (${cause.slice(0, 140)})`}`)
      }
      say("starting without it — recall waits honestly; fix the cause, then: docker compose -f infra/docker-compose.yml up -d")
      return verdict(url)
    }
    // The wait is never silent: a quiet minute reads as a hang — the
    // heartbeat states what is being waited on.
    if (waited > 0 && waited % 10_000 === 0) say(`still warming (${waited / 1000}s) — model loading; the machine starts once it answers`)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  say("embedder still warming after 60s — starting without waiting; recall catches up once it answers")
  return verdict(url)
}

run().catch((error: Error) => {
  say(`preflight failed (${String(error.message ?? error)}) — recall runs the built-in trigram card`)
})
