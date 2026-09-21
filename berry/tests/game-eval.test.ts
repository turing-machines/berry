import assert from "node:assert/strict"
import { globSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir, homedir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { encodeJson } from "../utils/json.ts"
import { Processor } from "../processor/processor.ts"
import { browserChecks, checkGameBrowser, gameActions, gameState, openGameBrowser, smokeActions, type BrowserFrame } from "../scripts/game-browser.ts"
import { gameArtifact, writeGameArtifact } from "../scripts/game-artifact.ts"
import { acceptGame, repairGame } from "../scripts/game-acceptance.ts"
import { reviewGame, reviewVerdict } from "../scripts/game-review.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { OpenRouterDialect } from "../adapters/models/openrouter/openrouter-model.ts"

const chromium = process.env["EVAL_CHROMIUM"] ?? globSync(join(homedir(), ".cache/puppeteer/chrome/*/chrome-linux64/chrome")).sort().at(-1)

test("perceptual findings retain structured details without accepting missing evidence", () => {
  assert.equal(reviewVerdict('{"status":"fail","findings":[{"observation":"clipped","action":"resize"}]}').status, "fail")
  assert.match(reviewVerdict('{"status":"fail","findings":[{"observation":"clipped","action":"resize"}]}').findings.join(), /resize/)
  assert.throws(() => reviewVerdict('{"status":"pass","findings":[]}'), /evidence/)
})

test("falling, an observer animation loop and missing evidence cannot pass acceptance", () => {
  const frame = (y: number): BrowserFrame => ({ state: { phase: "playing", player: { x: 0, y, vy: 100, grounded: false } }, observed: { draws: 0, rms: 0 }, title: "", viewport: { width: 960, height: 640 }, surfaces: [], dom: "", accessibility: {}, timestamp: 0, screenshot: "", screenshotHash: "same" })
  const checks = browserChecks([frame(10), frame(30)], [{ keys: ["Space"], ms: 100 }], [], false)
  assert.equal(checks["jumps"], false)
  assert.equal(checks["renders"], false)
  assert.equal(checks["fullPlaythrough"], false)
  assert.equal(acceptGame({ build: { ok: true } }).accepted, false)
})

test("final acceptance automatically returns defects before another execution and has a terminal bound", async () => {
  const events: string[] = []
  const rejected = acceptGame({ build: { ok: false, error: "rebuilt source lost a fix" } })
  const accepted = { ...rejected, accepted: true, defects: [] }
  let attempt = 0
  const result = await repairGame({ rounds: 3, execute: async () => { events.push("execute") }, verify: async () => { events.push("verify"); return ++attempt === 2 ? accepted : rejected }, feedback: value => { assert.match(value.defects.join(), /lost a fix/); events.push("feedback") } })
  assert.equal(result.accepted, true)
  assert.deepEqual(events, ["execute", "verify", "feedback", "execute", "verify"])
  let executions = 0, feedback = 0
  assert.equal((await repairGame({ rounds: 2, execute: async () => { executions++ }, verify: async () => rejected, feedback: () => { feedback++ } })).accepted, false)
  assert.equal(executions, 2)
  assert.equal(feedback, 2)
})

test("native browser preserves sessions, captures all console levels and actual media, and freezes artifact bytes", { skip: !chromium, timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-observation-"))
  const source = join(root, "source")
  mkdirSync(source)
  writeFileSync(join(source, "index.html"), readFileSync(new URL("./fixtures/platformer-observation.html", import.meta.url)))
  const artifact = gameArtifact(source)
  const session = await openGameBrowser({ artifact, chromium: chromium!, evidence: join(root, "evidence") })
  try {
    writeFileSync(join(source, "index.html"), "changed after capture")
    assert.notEqual(gameArtifact(source).id, artifact.id)
    writeGameArtifact(artifact, join(root, "copy"))
    assert.equal(gameArtifact(join(root, "copy")).id, artifact.id)
    const initial = await session.act(smokeActions)
    assert.equal(initial.artifact, artifact.id)
    assert.equal(initial.ok, true, JSON.stringify(initial.checks))
    assert.equal(initial.checks["fullPlaythrough"], false)
    for (const level of ["log", "info", "warn", "debug"]) assert.match(JSON.stringify(initial.console), new RegExp(level + " witness"))
    assert.match(JSON.stringify(initial.console), /"nested":\{"value":7\}/)
    assert.match(initial.frames[0]!.dom, /canvas/)
    assert.ok(initial.frames[0]!.accessibility)
    assert.equal(readFileSync(initial.screenshots[0]!).subarray(1, 4).toString(), "PNG")
    assert.equal(readFileSync(initial.audio[0]!).subarray(0, 4).toString(), "RIFF")
    const continued = await session.act([{ keys: ["ArrowRight"], ms: 1000 }])
    assert.ok(Number(gameState(continued.frames.at(-1)!.state)?.["level"]) >= 1)
    assert.ok(continued.frames.at(-1)!.timestamp > initial.frames.at(-1)!.timestamp)
    assert.equal(continued.frames[0]!.screenshotHash, initial.frames[0]!.screenshotHash)
    const errors = await session.act([{ keys: ["KeyR"], ms: 100 }])
    assert.match(errors.errors.join(), /error witness/)
    assert.match(errors.errors.join(), /exception witness/)
    assert.match(JSON.stringify(errors.network), /missing/)
    const memory = volatileMemory()
    const visual = new ScriptedModel([ScriptedModel.say('{"status":"fail","findings":["Rectangle placeholder visible"]}')])
    const audio = new ScriptedModel([ScriptedModel.say('{"status":"fail","findings":["Only a sustained tone is audible"]}')])
    const review = await reviewGame(memory, { visual, audio }, initial, "A polished platformer")
    assert.equal(review.visual.status, "fail")
    assert.equal(review.audio.status, "fail")
    assert.ok(visual.contexts[0]!.messages.some(m => m.content.some(p => p.kind === "data" && p.mediaType === "image/png")))
    assert.ok(audio.contexts[0]!.messages.some(m => m.content.some(p => p.kind === "data" && p.mediaType === "audio/wav")))
    assert.match(JSON.stringify(responsesInput(visual.contexts[0]!, { provider: "openrouter", model: "fixture", endpoint: "fixture", modalities: { input: ["text", "image"], output: ["text"] } })), /input_image/)
    assert.match(JSON.stringify(responsesInput(audio.contexts[0]!, { provider: "openrouter", model: "fixture", endpoint: "fixture", modalities: { input: ["text", "audio"], output: ["text"] } }, "line", new OpenRouterDialect())), /input_audio/)
    assert.match(review.observation, /^sha256:/)
  } finally { await session.close(); await session.close(); rmSync(root, { recursive: true, force: true }) }
})

test("browser cancellation and a missing executable release resources", { skip: !chromium, timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-browser-cancel-"))
  writeFileSync(join(root, "index.html"), "<canvas></canvas>")
  try {
    await assert.rejects(openGameBrowser({ directory: root, chromium: "/missing/browser", evidence: join(root, "missing") }), /ENOENT/)
    await assert.rejects(checkGameBrowser({ artifact: gameArtifact(root, ["missing"]), chromium: chromium!, evidence: join(root, "cancel"), actions: [{ keys: [], ms: 2000 }], signal: AbortSignal.timeout(900) }), /abort|cancel|closed/i)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("the complete platformer context compiles from one source and admits its exact recursive root argument", () => {
  const directory = new URL("./fixtures/platformer", import.meta.url).pathname
  const definitions = parseSourceBlock(readFileSync(`${directory}/main.md`, "utf8"), "main.md")
  const source = new Map(definitions.map((definition) => [definition.name, definition]))
  const bundle = compileSeed(source, "main")
  assert.deepEqual(bundle, compileSeed(readSource(directory), "main"))
  const memory = volatileMemory()
  const root = importBundle(memory, bundle)
  assert.equal(definitions.length, 9)
  assert.equal(closure(memory, root).length, 18)
  const processor = new Processor(memory, { resultBytes: 48_000 })
  const argument = memory.append(encodeJson({ self: `sha256:${root}`, brief: "Mario", workspace: "/workspace", budget: { calls: 64, depth: 3, rounds: 4, width: 4 } }), [root])
  const context = processor.compile(processor.origin(root, argument))
  assert.ok(context.addresses.includes(root.toString()))
  assert.ok(context.tools.some((tool) => tool.name === "call"))
  assert.ok(context.tools.some((tool) => tool.name === "integrate"))
})

test("browser input sequences bound actions and reject unsupported controls", () => {
  assert.deepEqual(gameActions(smokeActions), smokeActions)
  assert.throws(() => gameActions([{ keys: ["Teleport"], ms: 100 }]), /unsupported/)
  assert.throws(() => gameActions([{ keys: [], ms: 2001 }]), /2000/)
  assert.throws(() => gameActions([{ keys: [], ms: -1 }]), /0 through/)
  assert.throws(() => gameActions(Array.from({ length: 101 }, () => ({ keys: [], ms: 0 }))), /100/)
})

test("browser checks accept equivalent game-state spellings without inventing missing observations", () => {
  assert.equal(gameState(null), null)
  assert.deepEqual(gameState({ state: "play", x: 4, y: 8 })?.["player"], { state: "play", x: 4, y: 8 })
  assert.equal(gameState({ phase: "playing", paused: true })?.["phase"], "paused")
  assert.deepEqual(gameState({ phase: "playing", hero: { x: 1 } })?.["player"], { x: 1 })
  assert.equal(gameState({})?.["phase"], undefined)
})
