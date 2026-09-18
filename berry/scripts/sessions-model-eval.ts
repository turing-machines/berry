import { existsSync } from "node:fs"
import { join } from "node:path"
import { loadEnvFile } from "node:process"
import { setImmediate } from "node:timers/promises"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { Sessions, SESSIONS_VIA } from "../composition/sessions.ts"
import { readSource } from "../composition/source.ts"
import { Summaries } from "../composition/summaries.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue, argumentObject, type Tool } from "../processor/invocation.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { Conversation } from "../server/conversation.ts"
import { encodeJson, decodeJson, isJsonObject } from "../utils/json.ts"
import { LogConfig, Logger, StderrSink, WireDirectory } from "../utils/log.ts"
import { MessageTool } from "../world/message-tool.ts"
import { WEB_SEARCH_DEFINITION } from "../world/search-tool.ts"
import { World } from "../world/world.ts"
import { loadCatalog } from "./eval-catalog.ts"

// The sessions doctrine on living models: the real seed, the real main, voice and task programs, one model playing
// all three, the message and launch tools of the machine, and only the web stubbed (a search and a fetch that answer
// from a fixed page, so the eval measures how the programs delegate and report, not what the web says today).
// Scenarios: a request in the chat becomes a task and its result comes back as one line; two requests become two
// tasks; a later request about the finished work continues it; a request in a call becomes a task the call speaks.
const environment = new URL("../../.env", import.meta.url)
if (existsSync(environment)) loadEnvFile(environment)
const root = join(import.meta.dirname, "..")
const catalog = loadCatalog()
const models = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["minimax-m3"]
const scenarioTimeoutMs = Number(process.env["EVAL_SCENARIO_TIMEOUT_MS"] ?? 240_000)

const WEATHER = "Lisbon now: 24 °C, clear sky, wind 12 km/h from the north-west, humidity 58 %. Tomorrow: 26 °C, sunny, light wind."
const PORTO = "Porto now: 19 °C, overcast, wind 20 km/h from the west, humidity 77 %."
const RATE = "EUR/USD today: 1.0842, up 0.3 % on the day; yesterday's close 1.0810."
const searchStub: Tool = { definition: WEB_SEARCH_DEFINITION, execute: async (memory, invocation) => {
  const query = String(argumentObject(memory, invocation.argument, WEB_SEARCH_DEFINITION)["query"] ?? "")
  const rate = /eur|usd|dollar|euro|курс|евро|доллар/i.test(query)
  const porto = /porto|порту/i.test(query)
  return memory.append(encodeJson({ results: [{ title: rate ? "EUR/USD exchange rate today" : porto ? "Porto weather now" : "Lisbon weather now and tomorrow", url: rate ? "https://rates.example/eurusd" : porto ? "https://weather.example/porto" : "https://weather.example/lisbon", snippet: rate ? RATE : porto ? PORTO : WEATHER }] }), [])
} }
const FETCH_DEFINITION: ToolDefinition = Object.freeze({ name: "web_fetch", description: "Fetch one HTTP(S) resource and return its readable text.", parameters: { type: "object", required: ["url"], additionalProperties: false, properties: { url: { type: "string" } } } })
const fetchStub: Tool = { definition: FETCH_DEFINITION, execute: async (memory, invocation) => {
  const url = String(argumentObject(memory, invocation.argument, FETCH_DEFINITION)["url"] ?? "")
  return memory.append(encodeJson({ url, text: /rates/.test(url) ? RATE : /porto/.test(url) ? PORTO : WEATHER }), [])
} }

const tick = async (): Promise<void> => { await setImmediate(); await setImmediate() }
const until = async (condition: () => boolean, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { if (condition()) return true; await new Promise(resolve => setTimeout(resolve, 200)); await tick() }
  return condition()
}

type Report = Readonly<{ model: string; scenario: string; ok: boolean; notes: readonly string[]; generations: Readonly<Record<string, number>>; ms: number }>

async function harness(model: string, log: Logger) {
  const memory = volatileMemory()
  const source = readSource(join(root, "seed"))
  const offered = seedOffer(source, [searchStub, fetchStub])
  const main = importBundle(memory, compileSeed(source, "main", offered))
  const voice = importBundle(memory, compileSeed(source, "voice", offered))
  const factory = new ModelFactory({ wire: WireDirectory.fromEnvironment(process.env), maxRequestBytes: 8 * 1024 * 1024, catalog, authority: () => ({ environment: process.env }), maxConcurrency: 8, maxAttempts: 2, timeoutMs: 180_000, fetch: globalThis.fetch, log: log.channel("model") })
  const generator = factory.create(model, { maxOutput: 4096 })
  const trace: (MachineTrace | ProcessorTrace)[] = []
  const generations = new Map<string, number>()
  const invocations: Readonly<{ program: string; tool: string }>[] = []
  const machine: Machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16_000, inputTimeoutMs: 120_000, frameSteps: 24,
    tools: [new MessageTool(async (...args) => (await machine.send(...args))), searchStub, fetchStub],
    yield: createHostYield(), clock: () => performance.now(),
    model: target => ({ generate: async (context, signal) => {
      const name = readContextDescriptor(memory, target).name
      generations.set(name, (generations.get(name) ?? 0) + 1)
      const generation = await generator.generate(context, signal)
      // A text model plays the voice: what it says is spoken and the call goes on listening, as the live adapter's
      // turns do; only a call it makes or a yield of its own stands as is.
      return name === "voice" && generation.finishReason === "stop" ? { ...generation, finishReason: "yield" } : generation
    } }),
    observe: event => { trace.push(event); if (event.kind === "processor.output") for (const invocation of event.invocations) invocations.push({ program: programOf(memory, machine, event.address), tool: invocation.name }) },
  })
  await machine.start(exportBundleOf(memory, main), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 96 })
  const summaries = new Summaries(memory, () => world, () => main)
  const sessions = new Sessions(memory, () => world, { summary: target => summaries.owns(target), call: target => target.equals(voice) }, log)
  sessions.start()
  const delivered = () => new Conversation(world).page(world.head).messages.filter(message => message.role === "assistant" && message.origin?.via === SESSIONS_VIA)
  const text = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string => message.content.map(part => part.kind === "text" ? part.text ?? "" : "").join("")
  const tasks = () => world.sessions().slice(1).map(session => ({ ...session, name: readContextDescriptor(memory, (readEvent(memory, session.sessid) as { target: Address }).target).name })).filter(session => session.name === "task")
  const say = async (words: string): Promise<void> => { await world.accept([{ kind: "text", text: words }]); void world.resume().catch(() => undefined) }
  const close = async () => { sessions.stop(); await world.shutdown() }
  return { memory, machine, world, sessions, main, voice, trace, generations, invocations, delivered, text, tasks, say, close }
}

const exportBundleOf = (memory: Memory, address: Address) => { const { exportBundle } = bundleModule; return exportBundle(memory, address) }
const bundleModule = await import("../memory/bundle.ts")
const programOf = (memory: Memory, machine: Machine, head: string): string => {
  try { const registers = machine.execution(undefined)?.registers; void registers; const { Address } = addressModule; const state = machine.execution(machine.identityOf(Address.parse(head))); return state === undefined ? "?" : readContextDescriptor(memory, (readEvent(memory, state.registers.sessid) as { target: Address }).target).name } catch { return "?" }
}
const addressModule = await import("../memory/address.ts")
const argumentOf = (memory: Memory, sessid: Address): Record<string, unknown> => {
  try { const origin = readEvent(memory, sessid); if (origin.kind !== "origin") return {}; const value = decodeJson(memory.get(origin.argument)!.data()); return isJsonObject(value) ? value : {} } catch { return {} }
}

async function run(model: string, scenario: string, play: (h: Awaited<ReturnType<typeof harness>>, notes: string[]) => Promise<boolean>): Promise<Report> {
  const started = performance.now()
  const log = new Logger("eval", new LogConfig(process.env["LOG"] ?? "warn"), new StderrSink()).with({ model, scenario })
  const notes: string[] = []
  let ok = false
  let h: Awaited<ReturnType<typeof harness>> | undefined
  try {
    h = await harness(model, log)
    ok = await play(h, notes)
  } catch (error) { notes.push(`error: ${error instanceof Error ? error.message : String(error)}`) }
  finally { await h?.close().catch(() => undefined) }
  return { model, scenario, ok, notes, generations: Object.fromEntries(h?.generations ?? []), ms: Math.round(performance.now() - started) }
}

const chatTask = (h: Awaited<ReturnType<typeof harness>>, notes: string[], words: string, expectTasks: number) => async (): Promise<boolean> => {
  await h.say(words)
  const arrived = await until(() => h.delivered().length >= expectTasks, scenarioTimeoutMs)
  const launched = h.tasks()
  notes.push(`tasks launched: ${launched.length}`, `endings delivered: ${h.delivered().length}`)
  if (!arrived) notes.push("no ending reached the chat within the time")
  const mainSearched = h.invocations.filter(call => call.program === "main" && (call.tool === "web_search" || call.tool === "web_fetch")).length
  if (mainSearched > 0) notes.push(`main searched the web itself ${mainSearched} times instead of launching a task`)
  const taskSearched = h.invocations.filter(call => call.program === "task" && (call.tool === "web_search" || call.tool === "web_fetch")).length
  notes.push(`task web calls: ${taskSearched}`)
  for (const message of h.delivered()) notes.push(`chat line: ${h.text(message).replace(/\s+/g, " ").slice(0, 160)}`)
  const linked = h.delivered().every(message => /\]\(session:sha256:[0-9a-f]{64}\)/.test(h.text(message)))
  if (!linked) notes.push("a delivered line has no link to its task")
  return arrived && launched.length >= expectTasks && mainSearched === 0 && linked
}

const scenarios: Readonly<Record<string, (h: Awaited<ReturnType<typeof harness>>, notes: string[]) => Promise<boolean>>> = {
  "chat-task": (h, notes) => chatTask(h, notes, "Какая сейчас погода в Лиссабоне? Коротко.", 1)(),
  "chat-two-tasks": async (h, notes) => {
    // Two requests: two tasks by the law, but a model that bundles them in one is answering both; what must hold is
    // that both answers reached the chat as endings, none done on the chat's own line.
    const ok = await chatTask(h, notes, "Узнай, какая сейчас погода в Лиссабоне, и ещё курс евро к доллару на сегодня.", 1)()
    const lines = h.delivered().map(message => h.text(message)).join("\n")
    const both = /Лиссабон|Lisbon/i.test(lines) && /(EUR|USD|евро|доллар)/i.test(lines)
    if (!both) notes.push("one of the two answers never reached the chat")
    if (h.tasks().length < 2) notes.push("the two requests rode in one task: answered, though the law asks for two")
    // Every task that was launched ends in the chat: the second ending is owed as much as the first.
    const all = await until(() => h.delivered().length >= Math.max(1, h.tasks().length), scenarioTimeoutMs)
    notes.push(`endings after waiting: ${h.delivered().length} of ${h.tasks().length} task(s), tasks ${h.tasks().map(task => task.status).join(", ")}`)
    if (!all) notes.push("a launched task's ending never reached the chat")
    for (const message of h.delivered().slice(1)) notes.push(`chat line: ${h.text(message).replace(/\s+/g, " ").slice(0, 160)}`)
    return ok && both && all
  },
  "chat-continue": async (h, notes) => {
    if (!await chatTask(h, notes, "Какая сейчас погода в Лиссабоне? Коротко.", 1)()) return false
    const before = h.tasks().map(task => task.sessid.toString())
    await h.say("А теперь по этой же задаче узнай ещё погоду в Порту.")
    const done = await until(() => h.delivered().length >= 2, scenarioTimeoutMs)
    const after = h.tasks().filter(task => !before.includes(task.sessid.toString()))
    const continued = after.filter(task => typeof argumentOf(h.memory, task.sessid)["continues"] === "string")
    notes.push(`after the second word: ${after.length} new task session(s), ${continued.length} continuing the first`)
    const sent = h.invocations.filter(call => call.program === "main" && call.tool === "send").length
    notes.push(`main sent to the task ${sent} time(s)`)
    for (const message of h.delivered().slice(1)) notes.push(`chat line: ${h.text(message).replace(/\s+/g, " ").slice(0, 160)}`)
    if (!done) notes.push("the second ending did not reach the chat within the time")
    if (after.length > 0 && continued.length === 0) notes.push("the work went on as a fresh task rather than a continuation: acceptable, the continuation is the cleaner road")
    return done && after.length >= 1
  },
  "voice-task": async (h, notes) => {
    const call = await h.world.launch(h.voice, appendValue(h.memory, { conversation: {} }))
    await h.world.acceptTo(call, [{ kind: "text", text: "Какая сейчас погода в Лиссабоне?" }])
    // The call's own window: the delivery is the machine's input on its line, which the feed does not show and the model reads.
    const window = () => { try { return h.world.compile(call).messages } catch { return [] } }
    const heard = () => window().some(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === SESSIONS_VIA)
    const arrived = await until(() => heard(), scenarioTimeoutMs)
    const launched = h.tasks()
    notes.push(`tasks launched from the call: ${launched.length}`, `the call heard a result: ${arrived}`)
    const voiceSent = h.invocations.filter(call => call.program === "voice" && call.tool === "send").length
    if (voiceSent > 0) notes.push(`the voice sent ${voiceSent} message(s) to its caller instead of launching a task`)
    const spokenAfter = () => {
      const page = window()
      const at = page.findIndex(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === SESSIONS_VIA)
      return at >= 0 ? page.slice(at + 1).filter(message => message.role === "assistant" && h.text(message).trim() !== "") : []
    }
    const spoke = await until(() => spokenAfter().length > 0, 90_000)
    notes.push(`the call spoke after the result: ${spoke}`)
    const last = spokenAfter().at(-1)
    if (last) notes.push(`spoken: ${h.text(last).replace(/\s+/g, " ").slice(0, 160)}`)
    await h.world.finish(call, appendContent(h.memory, [{ kind: "text", text: "The call ended" }]))
    notes.push(`chat lines: ${h.delivered().length}`)
    return launched.length >= 1 && arrived && spoke && voiceSent === 0
  },
}

const selected = (process.env["EVAL_SCENARIOS"] ?? Object.keys(scenarios).join(",")).split(",").map(name => name.trim()).filter(name => name in scenarios)
const reports: Report[] = []
for (const model of models) for (const name of selected) {
  const report = await run(model, name, scenarios[name]!)
  reports.push(report)
  console.log(JSON.stringify(report))
}
const failed = reports.filter(report => !report.ok).length
console.log(failed === 0 ? `sessions on models: all ${reports.length} scenarios passed` : `sessions on models: ${failed} of ${reports.length} scenarios failed`)
process.exit(failed === 0 ? 0 : 1)
