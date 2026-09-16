import { decodeUtf8 } from "../utils/utf8.ts"
import { errorMessage } from "../utils/errors.cjs"
import { LogConfig, Logger, StderrSink, WireDirectory } from "../utils/log.ts"
import { encodeJson } from "../utils/json.ts"
import { evalValue } from "./eval-value.ts"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { globSync } from "node:fs"
import { FileHead, FileStorage } from "../adapters/storage/file-storage.ts"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { Diagnostics } from "../composition/diagnostics.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference, parseReference } from "../processor/references.ts"
import { readEvent } from "../processor/record.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { FileTools } from "../world/files.ts"
import { openGameBrowser, smokeActions, type BrowserResult } from "./game-browser.ts"
import { GameBrowserTools, admitGameArtifact } from "./game-browser-tools.ts"
import { gameArtifact, writeGameArtifact } from "./game-artifact.ts"
import { reviewGame } from "./game-review.ts"
import { acceptGame, repairGame, type GameAcceptance } from "./game-acceptance.ts"
import { loadCatalog } from "./eval-catalog.ts"

const root = resolve(import.meta.dirname, "..")
const environment = join(root, "..", ".env")
if (existsSync(environment)) loadEnvFile(environment)
const integer = (name: string, fallback: number): number => {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`)
  return value
}
const models = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
if (models.length === 0) models.push("minimax-m3")
if (new Set(models).size !== models.length) throw new Error("duplicate evaluation model")
const directory = resolve(process.env["EVAL_DIR"] ?? join(root, ".berry", "game-evals", new Date().toISOString().replaceAll(":", "-")))
mkdirSync(directory, { recursive: true })
const chromium = process.env["EVAL_CHROMIUM"] ?? globSync(join(homedir(), ".cache/puppeteer/chrome/*/chrome-linux64/chrome")).sort().at(-1)
if (chromium === undefined || !existsSync(chromium)) throw new Error("set EVAL_CHROMIUM to an installed Chromium executable")
if (!HostComputer.isolationAvailable()) throw new Error("game eval requires working bubblewrap isolation")
const resumed = process.argv.includes("--resume")
const bundle = resumed ? readFileSync(join(directory, "context.bundle")) : compileSeed(readSource(join(root, "tests/fixtures/platformer")), "main")
if (!resumed) {
  writeFileSync(join(directory, "context.bundle"), bundle)
  writeFileSync(join(directory, "main.md"), readFileSync(join(root, "tests/fixtures/platformer/main.md")))
}
const limits = { rounds: integer("EVAL_ROUNDS", 4), timeoutMs: integer("EVAL_TIMEOUT_MS", 1_200_000), requestTimeoutMs: integer("EVAL_REQUEST_TIMEOUT_MS", 300_000), maxSteps: integer("EVAL_STEPS", 384), frameSteps: integer("EVAL_FRAME_STEPS", 128), maxConcurrency: integer("EVAL_MODEL_CONCURRENCY", 6), maxOutput: integer("EVAL_MAX_OUTPUT", 24_000) }
const brief = process.env["EVAL_BRIEF"] ?? "Create a detailed, polished, playable Mario-style 2D platformer for a browser: an animated plumber hero, three distinct levels, running and variable jumps, coins, enemies, power-ups, checkpoints, hazards, secrets and a final goal. Include cohesive detailed graphics, layered scenery, animation, particles, melodic looping music and distinct sound effects. Provide title, HUD, pause, mute, restart and victory screens. Build, actually playtest, fix observed defects, and deliver complete local source/assets plus dist/index.html. Use your recursive studio context to organize meaningful parallel work. A playable vertical slice should exist early; finish and package the best complete game within the explicit budget. Required controls: ArrowLeft/ArrowRight, Space, Enter, Escape, M. Provide read-only window.__gameState() telemetry from the actual simulation as specified by design. No external runtime services or CDN dependencies. Write a Node build.mjs; the final directory is /workspace/release. Browser tools provide native image/audio review, full logs and persistent sessions. Use their evidence to repair the actual game."
const catalog = loadCatalog()
for (const model of models) catalog.entry(model)
const cancellation = new AbortController()
const stop = (): void => cancellation.abort(new Error("game evaluation interrupted by operator"))
process.once("SIGINT", stop)
process.once("SIGTERM", stop)

const run = async (name: string) => {
  const output = join(directory, encodeURIComponent(name))
  const workspace = join(output, "workspace")
  const state = join(output, "state")
  mkdirSync(workspace, { recursive: true })
  mkdirSync(state, { recursive: true })
  const started = performance.now()
  const log = new Logger("eval", new LogConfig(process.env["LOG"] ?? "trace"), new StderrSink(join(output, "trace.jsonl"))).with({ model: name })
  const diagnostics = new Diagnostics(log, () => performance.now())
  const memory = new Memory(new FileStorage(join(state, "blocks")), diagnostics.observe)
  const graphRoot = importBundle(memory, bundle)
  const host = new HostComputer({ root: workspace, temporary: join(workspace, ".tmp"), hidden: [root, environment, state], environment: { PATH: process.env["PATH"], LANG: "C.UTF-8" } })
  const computer = new ComputerTools(host, 24_000)
  const fileLimits = { bytes: 32 * 1024 * 1024, entries: 20_000, depth: 64 }
  const files = new FileTools(new FileSystem({ root: workspace, create: true, spellings: { "/workspace": workspace }, limits: fileLimits }), fileLimits)
  const factory = new ModelFactory({ wire: WireDirectory.fromEnvironment(process.env), maxRequestBytes: 8 * 1024 * 1024, catalog, authority: () => ({ environment: process.env }), maxAttempts: 2, timeoutMs: limits.requestTimeoutMs, maxConcurrency: limits.maxConcurrency, fetch: globalThis.fetch, log: log.channel("model") })
  // The reviewers read pictures and sound: the baseline sees, and the catalog's first row that hears listens, unless named.
  const audioModel = process.env["EVAL_AUDIO_MODEL"] ?? catalog.names("request").find(row => catalog.entry(row).modalities.input.includes("audio"))
  if (audioModel === undefined) throw new Error("set EVAL_AUDIO_MODEL to a catalog row that reads audio")
  const reviewers = { visual: factory.create(process.env["EVAL_VISUAL_MODEL"] ?? "minimax-m3", { maxOutput: 6000 }), audio: factory.create(audioModel, { maxOutput: 3000 }) }
  const browserTools = new GameBrowserTools({ workspace, evidence: join(output, "browser"), chromium, reviewers, brief })
  let totalSteps = 0
  const model = factory.create(name, { maxOutput: limits.maxOutput })
  const heads = new FileHead(state)
  const machine = new Machine({ memory, heads, model: () => model, tools: [...computer.tools, ...files.tools, ...browserTools.tools], resultBytes: 48_000, frameSteps: limits.frameSteps, yield: createHostYield(), observe: event => { diagnostics.observe(event); if (event.kind === "machine.model") totalSteps++ } })
  if (resumed) {
    await machine.start()
    if (process.env["EVAL_FEEDBACK_FILE"] !== undefined) (await machine.input([{ kind: "text", text: readFileSync(process.env["EVAL_FEEDBACK_FILE"], "utf8") }]))
  } else {
    if (heads.read() !== undefined) throw new Error("use a fresh EVAL_DIR or --resume")
    await machine.start(bundle, appendValue(memory, { self: reference(graphRoot), brief, workspace: "/workspace", budget: { calls: 64, depth: 3, rounds: 4, width: 4 } }))
  }
  let error: string | undefined
  let artifact: unknown
  let acceptance: GameAcceptance = acceptGame({ build: { ok: false, error: "not evaluated" } })
  const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(limits.timeoutMs)])
  const release = join(workspace, "release"), dist = join(release, "dist")
  let verification = 0
  log.info("game.begin", { directory: output, root: graphRoot.toString(), limits, resumed })
  const verify = async (): Promise<GameAcceptance> => {
    const evidence = join(output, "verification", String(Date.now()) + "-" + ++verification)
    mkdirSync(evidence, { recursive: true })
    let source: string | undefined, built: string | undefined
    let build: { ok: boolean; error?: string } = { ok: false }
    let browser: BrowserResult | undefined
    let review: Awaited<ReturnType<typeof reviewGame>> | undefined
    try {
      // The independent builder sees only a frozen source copy, without stale dist.
      const snapshot = gameArtifact(release, ["dist", "node_modules", ".git", ".tmp", ".evidence", "external-build.log"])
      source = snapshot.id
      const sourceGraph = admitGameArtifact(memory, snapshot)
      const isolated = join(evidence, "source")
      writeGameArtifact(snapshot, isolated)
      const builder = new HostComputer({ root: isolated, temporary: join(isolated, ".tmp"), hidden: [root, environment, state], environment: { PATH: process.env["PATH"], LANG: "C.UTF-8" } })
      const building = await builder.spawn({ request: "eval-build-" + verification, command: "node build.mjs", cwd: "/workspace" }, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
      let transcript = ""
      try {
        for await (const event of building.events()) {
          if (event.kind === "exit") build = { ok: event.code === 0, ...(event.code === 0 ? {} : { error: "build exited " + event.code }) }
          else if (transcript.length < 64_000) transcript += decodeUtf8(event.bytes, false)
        }
      } finally { await building.stop() }
      writeFileSync(join(evidence, "build.log"), transcript)
      if (!build.ok) throw new Error(build.error ?? "clean build failed")
      const candidate = gameArtifact(join(isolated, "dist"))
      built = candidate.id
      const candidateGraph = admitGameArtifact(memory, candidate)
      const session = await openGameBrowser({ artifact: candidate, evidence: join(evidence, "browser"), chromium, signal })
      try {
        browser = await session.act(smokeActions, signal)
      } finally { await session.close() }
      // Replay a successful observed route only when its exact built bytes match.
      const route = browserTools.observations.findLast(value => value.artifact === built && value.checks["fullPlaythrough"])
      if (route) {
        const replay = await openGameBrowser({ artifact: candidate, evidence: join(evidence, "playthrough"), chromium, signal })
        try {
          let played: BrowserResult | undefined
          for (let i = 0; i < route.actions.length; i += 100) played = await replay.act(route.actions.slice(i, i + 100), signal)
          if (played) {
            // Functional smoke and playthrough remain independently recorded.
            browser = { ...browser, checks: { ...browser.checks, fullPlaythrough: played.checks["fullPlaythrough"] === true && !played.errors.length && !played.truncated },
              frames: [...browser.frames, ...played.frames], screenshots: [...browser.screenshots, ...played.screenshots], audio: [...browser.audio, ...played.audio] }
          }
        } finally { await replay.close() }
      }
      review = await reviewGame(memory, reviewers, browser, brief, signal)
      const result = acceptGame({ source, artifact: built, build, browser, review })
      const proof = memory.append(encodeJson({ accepted: result.accepted, defects: result.defects, sourceGraph: reference(sourceGraph), artifactGraph: reference(candidateGraph), observation: review.observation, visual: review.visual.evidence, audio: review.audio.evidence }), [sourceGraph, candidateGraph, ...[review.observation, review.visual.evidence, review.audio.evidence].map(r => parseReference(r, "review"))])
      // Every acceptance observation is retained in ordinary machine history.
      await machine.input([{ kind: "text", text: "Independent acceptance evidence for the exact clean build. Load its observation reference for full media, console and review findings." }, { kind: "data", address: proof, mediaType: "application/json" }])
      writeFileSync(join(evidence, "acceptance.json"), JSON.stringify(result, null, 2))
      // Keep a playable inspected build even if some acceptance criteria fail.
      writeGameArtifact(candidate, join(output, "playable", candidate.id))
      writeFileSync(join(output, "play.sh"), '#!/usr/bin/env bash\nset -euo pipefail\ncd -- "$(dirname -- "$0")/playable/' + candidate.id + '"\nexec python3 -m http.server "${1:-8000}" --bind 127.0.0.1\n', { mode: 0o755 })
      return result
    } catch (failure) {
      if (signal.aborted) throw failure
      return acceptGame({ ...(source ? { source } : {}), ...(built ? { artifact: built } : {}), build: { ok: false, error: errorMessage(failure) } })
    }
  }
  let executionOk = false
  try {
    acceptance = await repairGame({
      rounds: limits.rounds, signal,
      execute: async () => {
        if (totalSteps >= limits.maxSteps) throw new Error("total game execution step budget exhausted")
        await machine.run(limits.maxSteps - totalSteps, signal)
        executionOk = machine.status === "terminal"
        const terminal = readEvent(memory, machine.head)
        if (terminal.kind === "return") artifact = evalValue(memory, terminal.value)
      },
      verify,
      feedback: async (result, round) => {
        acceptance = result
        await machine.input([{ kind: "text", text: JSON.stringify({ kind: "acceptance_rejection", round, remainingRounds: limits.rounds - round, source: result.source, artifact: result.artifact, defects: result.defects, instruction: "Continue the workflow on the existing game. Repair these defects in SOURCE, rebuild and recheck. Use browser_open/browser_act to observe and complete all three levels through real controls. Evidence applies only to matching artifacts. Do not declare complete with missing evidence. If the budget is exhausted, the evaluation remains incomplete." }) }])
        log.info("game.acceptance.reject", { round, defects: result.defects })
      },
    })
  } catch (failure) { error = errorMessage(failure) }
  finally { await browserTools.close(); await computer.shutdown() }
  writeFileSync(join(output, "execution.bundle"), machine.export())
  const terminal = machine.registers
  const technicalOk = acceptance.build.ok && acceptance.browser?.ok === true
  const summary = { model: name, limits, totalSteps, milliseconds: performance.now() - started, executionOk, accepted: acceptance.accepted && error === undefined, status: acceptance.accepted && error === undefined ? "complete" : "incomplete", technicalOk, acceptance, error, head: terminal.head.toString(), artifact, paths: { output, workspace, release, dist, play: join(output, "play.sh") }, diagnostics: diagnostics.summary() }
  if (existsSync(join(output, "summary.json"))) {
    mkdirSync(join(output, "attempts"), { recursive: true })
    writeFileSync(join(output, "attempts", `${Date.now()}.summary.json`), readFileSync(join(output, "summary.json")))
  }
  writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2))
  log.info("game.end", { executionOk: summary.executionOk, error, milliseconds: summary.milliseconds, release })
  console.log(JSON.stringify({ model: name, summary: join(output, "summary.json"), executionOk: summary.executionOk, error }))
  return summary
}

console.log(JSON.stringify({ directory, models, limits }))
const results = await Promise.allSettled(models.map(run))
writeFileSync(join(directory, "summary.json"), JSON.stringify(results.map((result, index) => result.status === "fulfilled" ? result.value : { model: models[index], error: String(result.reason) }), null, 2))
process.removeListener("SIGINT", stop)
process.removeListener("SIGTERM", stop)
if (results.some((result) => result.status === "rejected" || !result.value.accepted)) process.exitCode = 1
