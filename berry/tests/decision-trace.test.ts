import assert from "node:assert/strict"
import test from "node:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Composition } from "../composition/runtime.ts"
import { SESSIONS_VIA } from "../composition/sessions/via.ts"
import type { Classifier, Context, Generation } from "../model.ts"
import { until } from "../scripts/sessions-scenario.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { LogConfig, Logger, RotatingFile, StderrSink } from "../utils/log.ts"

type Line = Readonly<{ level: string; channel: string; event: string; data: Record<string, any> }>
const read = (file: string): Line[] => readFileSync(file, "utf8").split("\n").filter(line => line !== "").map(line => parseJson(line, { repair: false }) as Line)
const text = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string => message.content.map(part => part.kind === "text" ? part.text ?? "" : "").join("")

const catalog = ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}
  jev: {provider: router, wire: typesafe/jev-1.13, class: classifier, context: 32000, modalities: {input: [text], output: []}, price: {input: 0.042, output: 0}}
`)

// The owner's question of 2026-09-20, asked of a log alone: was the completion classifier called for the task, and
// why did the return pass. One life of the composition with the seed's own programs answers every part of it.
test("a session is explained from the log alone: the door says which checks ran on every ending and why one did not, the pages say what became of each link, the check says its grounds and its rule, and the machine names its code, its calls, its launch and its ending", { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-trace-"))
  mkdirSync(join(root, "workspace", "harbour"), { recursive: true })
  writeFileSync(join(root, "workspace", "harbour", "index.html"), "<!doctype html><h1>Harbour</h1>")
  const log = join(root, "machine.log")
  const rejected = (context: Context, code: string): boolean => context.messages.some(message => "rejection" in message && message.rejection === true && text(message).includes(code))
  const generate = async (context: Context): Promise<Generation> => {
    if (!/"request"/.test(context.argument?.text ?? "")) return JSON.stringify(context.messages).includes("sessid") ? ScriptedModel.say("Underway") : ScriptedModel.call("task", { request: "Make the harbour page" })
    return ScriptedModel.say(rejected(context, "harbor/index.html") ? "The page is ready and published: [Harbour](harbour/index.html)" : "The page is ready: [Harbour](harbor/index.html)")
  }
  const classify = (): Classifier => ({ classify: async (_state, questions) => "covered" in questions
    ? { answers: Object.fromEntries(Object.keys(questions).map(name => [name, { type: "noul" as const, noul: name === "covered" ? 0.9 : name === "claimed" ? 0.93 : 0.04 }])) } : { answers: {} } })
  const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "chat", BERRY_COMPUTER_UNSAFE: "1", OPENROUTER_API_KEY: "fixture-key-never-logged", SERPER_API_KEY: "", LOG: "info", LOG_FILE: log }, catalog, models: { create: () => ({ generate }), classify } })
  await runtime.ready
  t.after(async () => { await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) })
  await runtime.world.input([{ kind: "text", text: "Make the harbour page" }])
  const ended = (): boolean => runtime.world.compile().messages.some(message => message.role === "user" && message.origin?.via === SESSIONS_VIA)
  await until(() => ended() && !runtime.world.busy)
  const task = runtime.world.sessionsView({ ended: true }).find(session => session.name === "task")!.sessid.toString()
  const lines = read(log), of = (event: string): Line[] => lines.filter(line => line.event === event)

  const boot = of("machine.boot")[0]!
  assert.match(boot.data.code.digest, /^[0-9a-f]{64}$/, "the code's digest")
  assert.match(boot.data.seed.completion, /^[0-9a-f]{64}$/, "the seed's programs by their addresses")
  assert.deepEqual([boot.data.switches.LOG, boot.data.switches.completion.offered, boot.data.switches.completion.checks, boot.data.switches.generationWallMs], ["info", true, 2, 600_000])

  // (a) The chat's endings pass the door and are never asked about, and the line says so.
  const doors = of("door.generation")
  const chat = doors.filter(line => line.data.kind === "chat")
  assert.ok(chat.length >= 1, "the chat's ending has a door line")
  for (const line of chat) assert.deepEqual([line.data.completion, line.data.pages.ran, line.data.admitted], [{ ran: false, skipped: "not_a_task" }, true, true])
  assert.equal(doors.some(line => line.data.finish === "tool"), false, "a generation that calls is its tools' lines, never the door's")

  // (c) The pages: the link that names nothing refuses the words, and the check is not asked, which the line says too.
  const [absent, published] = doors.filter(line => line.data.session === task)
  assert.deepEqual([absent!.data.kind, absent!.data.title], ["task", "Make the harbour page"])
  assert.deepEqual(absent!.data.pages.links.map((link: Record<string, string>) => [link.path, link.outcome]), [["harbor/index.html", "absent"]])
  assert.deepEqual([absent!.data.pages.refused, absent!.data.completion, absent!.data.admitted, absent!.data.cause], [true, { ran: false, skipped: "already_refused_limit" }, false, "absent_page"])
  assert.deepEqual(published!.data.pages.links.map((link: Record<string, string>) => [link.path, link.outcome, /^screen:sha256:[0-9a-f]{64}$/.test(link.as!)]), [["harbour/index.html", "page", true]])

  // (b) The check: the facts, then the verdict with the ground evaluation of every question and the rule that decided.
  assert.deepEqual(of("completion.check").map(line => [line.data.session, line.data.check, line.data.of]), [[task, 1, 2]])
  const verdict = of("completion.unconfirmed")[0]!
  assert.deepEqual([verdict.data.session, verdict.data.rule, verdict.data.questions, verdict.data.grounded], [task, "finding_without_ground", ["claimed"], []])
  const claimed = verdict.data.grounds.find((ground: Record<string, unknown>) => ground.question === "claimed")
  assert.deepEqual(claimed, { question: "claimed", answer: 0.93, side: "finding", looked: ["absent_links", "unopened_links", "processes", "no_act"], held: false }, "over its side, and the machine held none of the facts the rule looks for")
  assert.deepEqual(verdict.data.grounds.find((ground: Record<string, unknown>) => ground.question === "covered"), { question: "covered", answer: 0.9, side: "ok", looked: ["heard_after_last_call", "no_act", "made_not_named"], held: false })
  assert.deepEqual([verdict.data.holds.acts, verdict.data.holds.absent_links], [1, 0], "the page the door published is the return's one act")
  assert.deepEqual([published!.data.completion.ran, published!.data.completion.verdict, published!.data.completion.rule, published!.data.admitted, published!.data.unconfirmed], [true, "unconfirmed", "finding_without_ground", true, 1])

  // The task's life beside the door: its launch and how it was routed, the call that asked for it, its return, its ending.
  assert.deepEqual(of("machine.launch").map(line => [line.data.session, line.data.program, line.data.request, line.data.how]), [[task, "task", "Make the harbour page", "no_candidates"]])
  const call = of("machine.tool.end").find(line => line.data.name === "task")!
  assert.deepEqual([call.level, call.data.outcome, call.data.subject, typeof call.data.ms], ["info", "success", "Make the harbour page", "number"])
  assert.ok(of("machine.tool.begin").some(line => line.data.name === "task" && line.data.sessid === runtime.world.sessions()[0]!.sessid.toString()))
  const rejection = of("processor.rejection").find(line => line.data.sessid === task)!
  assert.deepEqual([rejection.level, rejection.data.cause], ["warn", "absent_page"])
  const returned = of("processor.return").find(line => line.data.sessid === task)!
  assert.deepEqual([returned.data.made, returned.data.unconfirmed], [1, 1])
  assert.match(returned.data.words, /^The page is ready and published/)
  const delivered = of("task.delivered")[0]!
  assert.deepEqual([delivered.data.session, delivered.data.title, delivered.data.receivers, delivered.data.unconfirmed], [task, "Make the harbour page", [{ line: runtime.world.sessions()[0]!.sessid.toString(), kind: "chat", how: "publication" }], 1])
  assert.ok(of("machine.publication").some(line => line.data.via === SESSIONS_VIA && /^task /.test(line.data.words)), "the ending's publication on the chat line")
  assert.doesNotMatch(readFileSync(log, "utf8"), /fixture-key-never-logged/)

  // (d) A reset leaves the log where it stands and says so in it, before and after.
  const before = lines.length
  await runtime.reset()
  const after = read(log)
  assert.ok(after.length > before, "the log was appended to, never started over")
  assert.deepEqual(after.slice(0, before).map(line => line.event), lines.map(line => line.event))
  assert.deepEqual(after.filter(line => line.event === "machine.reset").map(line => line.data.phase), ["begin", "done"])
  assert.equal(after.filter(line => line.event === "machine.boot").length, 2, "the machine born of the reset names its code again")
})

test("a log inside the machine's own directory outlives the reset that erases the directory", { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-trace-"))
  const state = join(root, "state"), log = join(state, "runtime.log")
  mkdirSync(join(root, "workspace"), { recursive: true })
  const runtime = new Composition({ environment: { BERRY_DIR: state, BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "chat", BERRY_COMPUTER_UNSAFE: "1", OPENROUTER_API_KEY: "fixture", SERPER_API_KEY: "", LOG: "info", LOG_FILE: log }, catalog, models: { create: () => ({ generate: async () => ScriptedModel.say("Hello") }) } })
  await runtime.ready
  t.after(async () => { await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) })
  writeFileSync(`${log}.1`, "an older generation\n")
  const before = read(log).length
  await runtime.reset()
  assert.equal(readFileSync(`${log}.1`, "utf8"), "an older generation\n")
  assert.ok(read(log).length > before)
  assert.deepEqual(read(log).filter(line => line.event === "machine.reset").map(line => line.data.phase), ["begin", "done"])
})

// (e) Rotation bounds the log; nothing is ever truncated in place.
test("a log past its size becomes its first generation, the oldest of the kept goes, and two writers of one file rotate once", () => {
  const root = mkdtempSync(join(tmpdir(), "berry-rotate-"))
  try {
    const file = join(root, "machine.log"), rotation = { bytes: 1000, kept: 2 }
    const logger = new Logger("machine", new LogConfig("info"), new StderrSink(file, { write: () => undefined }, rotation))
    for (let at = 0; at < 60; at++) logger.info("line", { at, pad: "x".repeat(40) })
    assert.deepEqual(readdirSync(root).sort(), ["machine.log", "machine.log.1", "machine.log.2"], "two generations kept and no more")
    for (const name of readdirSync(root)) assert.ok(statSync(join(root, name)).size <= rotation.bytes, `${name} stands within the cap`)
    const kept = ["machine.log.2", "machine.log.1", "machine.log"].flatMap(name => read(join(root, name)).map(line => line.data["at"] as number))
    assert.deepEqual(kept, Array.from({ length: kept.length }, (_, at) => 60 - kept.length + at), "what is kept is the newest lines, whole and in order")
    // A second writer of the same file, as a machine born of a reset is, sees the first one's bytes and its rotation.
    const first = new RotatingFile(join(root, "shared.log"), { bytes: 100, kept: 1 }), second = new RotatingFile(join(root, "shared.log"), { bytes: 100, kept: 1 })
    first.append("a".repeat(60) + "\n"); second.append("b".repeat(60) + "\n"); first.append("c".repeat(30) + "\n")
    assert.equal(readFileSync(join(root, "shared.log.1"), "utf8"), "a".repeat(60) + "\n")
    assert.equal(readFileSync(join(root, "shared.log"), "utf8"), "b".repeat(60) + "\n" + "c".repeat(30) + "\n")
    assert.equal(existsSync(join(root, "shared.log.2")), false)
    // Without a rotation a file is a run's own artifact, appended whole.
    const whole = join(root, "trace.jsonl"), sink = new StderrSink(whole, { write: () => undefined })
    for (let at = 0; at < 50; at++) sink.write("y".repeat(100))
    assert.equal(statSync(whole).size, 50 * 101)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
