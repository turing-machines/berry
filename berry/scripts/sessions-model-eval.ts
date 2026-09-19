import { existsSync } from "node:fs"
import { join } from "node:path"
import { loadEnvFile } from "node:process"
import { setImmediate } from "node:timers/promises"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { SessionRegistry } from "../composition/sessions/registry.ts"
import { InterruptTool } from "../world/interrupt-tool.ts"
import { SESSIONS_VIA } from "../composition/sessions/via.ts"
import { readSource } from "../composition/source.ts"
import { Machine, type RoutingAsk, type MachineTrace } from "../machine.ts"
import { Routing } from "../composition/routing.ts"
import { classifierFrame } from "../model.ts"
import type { Address } from "../memory/address.ts"
import { importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { programClass, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue, argumentObject, type Tool } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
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
const FLIGHTS = "Flights Lisbon, Friday: TP 1234 06:40, TP 1240 09:15, FR 8811 13:05, TP 1256 18:30; from 89 EUR; baggage extra on FR."
const HOTELS = "Hotels Lisbon, Friday to Sunday: Hotel Alfama 120 EUR/night, Baixa Rooms 95 EUR/night, Tejo View 180 EUR/night; all with breakfast."
const SHOP = "Shop page: Nordic Lamps. Sections: About, Catalogue, Prices, Delivery. Prices: Table lamp 49 EUR, Speaking lamp 129 EUR, Wall lamp 79 EUR."
/** How long a slow page takes to answer, so a task stands open while the person adds a word. */
const slowMs = Number(process.env["EVAL_SLOW_PAGE_MS"] ?? 15_000)
const searchStub: Tool = { definition: WEB_SEARCH_DEFINITION, execute: async (memory, invocation) => {
  const query = String(argumentObject(memory, invocation.argument, WEB_SEARCH_DEFINITION)["query"] ?? "")
  const rate = /eur|usd|dollar|euro|exchange|rate/i.test(query)
  const porto = /porto/i.test(query)
  const flights = /flight|ticket|plane|airline/i.test(query)
  const hotel = /hotel|stay|room/i.test(query)
  const shop = /shop|store|lamp/i.test(query)
  if (flights || hotel || shop) return memory.append(encodeJson({ results: [{ title: flights ? "Flights to Lisbon on Friday" : hotel ? "Hotels in Lisbon" : "Nordic Lamps shop", url: flights ? "https://travel.example/flights-lisbon" : hotel ? "https://travel.example/hotels-lisbon" : "https://shop.example/nordic-lamps", snippet: "Open the page for the details." }] }), [])
  return memory.append(encodeJson({ results: [{ title: rate ? "EUR/USD exchange rate today" : porto ? "Porto weather now" : "Lisbon weather now and tomorrow", url: rate ? "https://rates.example/eurusd" : porto ? "https://weather.example/porto" : "https://weather.example/lisbon", snippet: rate ? RATE : porto ? PORTO : WEATHER }] }), [])
} }
const FETCH_DEFINITION: ToolDefinition = Object.freeze({ name: "web_fetch", description: "Fetch one HTTP(S) resource and return its readable text.", parameters: { type: "object", required: ["url"], additionalProperties: false, properties: { url: { type: "string" } } } })
const fetchStub: Tool = { definition: FETCH_DEFINITION, execute: async (memory, invocation) => {
  const url = String(argumentObject(memory, invocation.argument, FETCH_DEFINITION)["url"] ?? "")
  // A travel or a shop page answers slowly: the task that reads it stands open while the person adds a word.
  const slow = /travel\.example|shop\.example/.test(url)
  if (slow) await new Promise(resolve => setTimeout(resolve, slowMs))
  return memory.append(encodeJson({ url, text: /rates/.test(url) ? RATE : /porto/.test(url) ? PORTO : /flights/.test(url) ? FLIGHTS : /hotels/.test(url) ? HOTELS : /shop/.test(url) ? SHOP : WEATHER }), [])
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
  // The send tool is part of the offer the seed compiles against: a name in the offer binds to the real tool, a name
  // outside it to a placeholder nobody can call (2026-09-19: the chat and the voice had no send to route with, and
  // improvised with the messaging skill and raw calls).
  let machine!: Machine
  const messageTool = new MessageTool(async (...args) => (await machine.send(...args)))
  // The line's word for the one road that interrupts, wired as the composition wires it; the seed names it, so the
  // offer holds it: a name outside the offer compiles as a placeholder nobody can call.
  let registry: SessionRegistry | undefined
  const interruptTool = new InterruptTool(async (invocation, session, reason) => {
    const interrupted = await registry!.interrupt(session, { by: reference(machine.identityOf(invocation.request)), ...(reason === undefined ? {} : { reason }) })
    return appendValue(memory, { sessid: reference(session), interrupted, ...(interrupted ? { ended: "cancelled" } : {}) })
  })
  const offered = seedOffer(source, [messageTool, interruptTool, searchStub, fetchStub])
  // The routing stands as the composition stands it: the seed's program by its name, the catalog's classifier row classifying,
  // asked by the machine at the task's door; without a classifier row the eval runs as a machine without the organ.
  const routingProgram = source.has("routing") ? importBundle(memory, compileSeed(source, "routing", offered)) : undefined
  let routing: Routing | undefined
  const main = importBundle(memory, compileSeed(source, "chat", offered))
  const voice = importBundle(memory, compileSeed(source, "voice", offered))
  const factory = new ModelFactory({ wire: WireDirectory.fromEnvironment(process.env), maxRequestBytes: 8 * 1024 * 1024, catalog, authority: () => ({ environment: process.env }), maxConcurrency: 8, maxAttempts: 2, timeoutMs: 180_000, fetch: globalThis.fetch, log: log.channel("model") })
  const generator = factory.create(model, { maxOutput: 4096 })
  const classifierRow = catalog.role("classifier") ?? catalog.classRow("classifier")
  const classifier = classifierRow === undefined || factory.classify === undefined ? undefined : factory.classify(classifierRow)
  const trace: (MachineTrace | ProcessorTrace)[] = []
  const generations = new Map<string, number>()
  const invocations: Readonly<{ program: string; tool: string; to?: string; request?: string; continues?: string }>[] = []
  machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16_000, inputTimeoutMs: 120_000, frameSteps: 24,
    tools: [messageTool, interruptTool, searchStub, fetchStub],
    yield: createHostYield(), clock: () => performance.now(),
    ...(routingProgram === undefined || classifier === undefined ? {} : { routing: (ask: RoutingAsk) => routing === undefined ? Promise.resolve(undefined) : routing.choose(ask) }),
    model: target => ({ generate: async (context, signal) => {
      const program = readContextDescriptor(memory, target)
      const name = program.name
      generations.set(name, (generations.get(name) ?? 0) + 1)
      // A classifier program classifies on the classifier row, as the composition routes it; the rest generate.
      if (programClass(program) === "classifier" && classifier !== undefined) return classifierFrame(classifier, program.questions!).generate(context, signal)
      const generation = await generator.generate(context, signal)
      // A text model plays the voice: what it says is spoken and the call goes on listening, as the live adapter's
      // turns do; only a call it makes or a yield of its own stands as is.
      return name === "voice" && generation.finishReason === "stop" ? { ...generation, finishReason: "yield" } : generation
    } }),
    observe: event => { trace.push(event); if (event.kind === "processor.output") for (const invocation of event.invocations) {
      const args = argumentsOf(memory, invocation)
      invocations.push({ program: programOf(memory, machine, event.address), tool: invocation.name, ...(typeof args["to"] === "string" ? { to: args["to"] } : {}), ...(typeof args["request"] === "string" ? { request: args["request"] } : {}), ...(typeof args["continues"] === "string" ? { continues: args["continues"] } : {}) })
    } },
  })
  await machine.start(exportBundleOf(memory, main), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 96 })
  routing = routingProgram === undefined || classifier === undefined ? undefined : new Routing(memory, () => world, routingProgram, log.channel("routing"))
  // The chat's surface as the seed compiled it: the tools the eval judges by must stand there, or the eval judges nothing.
  for (const name of ["send", "interrupt", "task"]) if (!world.compile().tools.some(tool => tool.name === name)) throw new Error(`the harness offers no ${name}: the seed's offer and the machine's tools disagree`)
  const sessions = new SessionRegistry(memory, () => world, { chat: "chat", voice: "voice", summaries: {} }, { logger: log })
  registry = sessions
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
/** An invocation's arguments as JSON, or nothing when they are not an object. */
const argumentsOf = (memory: Memory, invocation: Readonly<{ argument?: unknown }>): Record<string, unknown> => {
  try { const { Address } = addressModule; const address = invocation.argument instanceof Address ? invocation.argument : Address.parse(String(invocation.argument)); const value = decodeJson(memory.get(address)!.data()); return isJsonObject(value) ? value : {} } catch { return {} }
}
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
  const mainSearched = h.invocations.filter(call => call.program === "chat" && (call.tool === "web_search" || call.tool === "web_fetch")).length
  if (mainSearched > 0) notes.push(`main searched the web itself ${mainSearched} times instead of launching a task`)
  const taskSearched = h.invocations.filter(call => call.program === "task" && (call.tool === "web_search" || call.tool === "web_fetch")).length
  notes.push(`task web calls: ${taskSearched}`)
  for (const message of h.delivered()) notes.push(`chat line: ${h.text(message).replace(/\s+/g, " ").slice(0, 160)}`)
  const linked = h.delivered().every(message => /\]\(session:sha256:[0-9a-f]{64}\)/.test(h.text(message)))
  if (!linked) notes.push("a delivered line has no link to its task")
  return arrived && launched.length >= expectTasks && mainSearched === 0 && linked
}

const scenarios: Readonly<Record<string, (h: Awaited<ReturnType<typeof harness>>, notes: string[]) => Promise<boolean>>> = {
  "chat-task": (h, notes) => chatTask(h, notes, "What is the weather in Lisbon right now? Keep it short.", 1)(),
  "chat-two-tasks": async (h, notes) => {
    // Two requests: two tasks by the law, but a model that bundles them in one is answering both; what must hold is
    // that both answers reached the chat as endings, none done on the chat's own line.
    const ok = await chatTask(h, notes, "Find out the weather in Lisbon right now, and also today's euro to dollar exchange rate.", 1)()
    const lines = h.delivered().map(message => h.text(message)).join("\n")
    const both = /Lisbon/i.test(lines) && /(EUR|USD|euro|dollar)/i.test(lines)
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
    if (!await chatTask(h, notes, "What is the weather in Lisbon right now? Keep it short.", 1)()) return false
    const before = h.tasks().map(task => task.sessid.toString())
    await h.say("Now, as part of the same task, find out the weather in Porto too.")
    const done = await until(() => h.delivered().length >= 2, scenarioTimeoutMs)
    const after = h.tasks().filter(task => !before.includes(task.sessid.toString()))
    const continued = after.filter(task => typeof argumentOf(h.memory, task.sessid)["continues"] === "string")
    notes.push(`after the second word: ${after.length} new task session(s), ${continued.length} continuing the first`)
    const sent = h.invocations.filter(call => call.program === "chat" && call.tool === "send").length
    notes.push(`main sent to the task ${sent} time(s)`)
    for (const message of h.delivered().slice(1)) notes.push(`chat line: ${h.text(message).replace(/\s+/g, " ").slice(0, 160)}`)
    if (!done) notes.push("the second ending did not reach the chat within the time")
    if (after.length > 0 && continued.length === 0) notes.push("the work went on as a fresh task rather than a continuation: acceptable, the continuation is the cleaner road")
    return done && after.length >= 1
  },
  "voice-task": async (h, notes) => {
    const call = await h.world.launch(h.voice, appendValue(h.memory, { conversation: {} }))
    await h.world.acceptTo(call, [{ kind: "text", text: "What is the weather in Lisbon right now?" }])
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

type Harness = Awaited<ReturnType<typeof harness>>
const RUNNING_MS = Number(process.env["EVAL_ROUTING_WAIT_MS"] ?? 60_000)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
/** The routing scenarios: words that go on with running work go to it by send; a new subject is a new task; a
 * pleasantry or a question the window answers is neither. Each starts a task on a slow page, so it stands open when
 * the next words come, and judges where the words went: the line's own sends and the tasks launched after. */
const routing = (line: "chat" | "voice") => {
  const speak = async (h: Harness, call: Address | undefined, words: string): Promise<void> => {
    if (call === undefined) await h.say(words)
    else await h.world.acceptTo(call, [{ kind: "text", text: words }])
  }
  const open = async (h: Harness): Promise<Address | undefined> => line === "chat" ? undefined : h.world.launch(h.voice, appendValue(h.memory, { conversation: {} }))
  const launched = async (h: Harness, count: number): Promise<boolean> => until(() => h.tasks().length >= count, scenarioTimeoutMs)
  const sends = (h: Harness) => h.invocations.filter(call => call.program === line && (call.tool === "send" || call.to !== undefined))
  const after = (h: Harness, before: readonly string[]) => h.tasks().filter(task => !before.includes(task.sessid.toString()))
  /** The messages another computation delivered to a task's line: the effect of a send, however the line spelled it. */
  const heardBy = (h: Harness, sessid: Address): number => { try { return h.world.compile(sessid).messages.filter(message => message.role === "user" && (message.origin?.via === "host:task" || message.content.some(part => part.kind === "text" && /^Message from another computation/.test(part.text)))).length } catch { return 0 } }
  /** The line's own words after a point: what it said instead of, or beside, its calls. */
  const saidBy = (h: Harness, call: Address | undefined, since: number): string => {
    try { const page = call === undefined ? new Conversation(h.world).page(h.world.head).messages : h.world.compile(call).messages; return page.slice(since).filter(message => message.role === "assistant").map(message => h.text(message)).join(" / ").replace(/\s+/g, " ").slice(0, 200) } catch { return "" }
  }
  const pageLength = (h: Harness, call: Address | undefined): number => { try { return call === undefined ? new Conversation(h.world).page(h.world.head).messages.length : h.world.compile(call).messages.length } catch { return 0 } }
  /** The processor's refusals since a point in the trace: a send the line spelled wrong is refused, never sent. */
  const refusals = (h: Harness, since: number): string => h.trace.slice(since).flatMap(event => event.kind === "processor.rejection" ? [event.reason.replace(/\s+/g, " ").slice(0, 160)]
    // A tool that failed says why as well: a line that repeats a failing call is read from the reason it was given.
    : event.kind === "machine.invocation.failure" ? [`tool failed: ${String(event.reason).replace(/\s+/g, " ").slice(0, 200)}`] : []).join(" || ")
  /** The words after a task is open: they belong to it (a send to its session), or, when it ended first, to it by send or by a task that continues it. */
  const refine = async (h: Harness, notes: string[], first: string, second: string, pick?: (request: string) => boolean): Promise<boolean> => {
    const call = await open(h)
    await speak(h, call, first)
    if (!await launched(h, 1)) { notes.push(`no task launched for: ${first.slice(0, 40)}`, `the line said: ${saidBy(h, call, 0) || "nothing"}`); return false }
    if (pick !== undefined) { await until(() => h.tasks().length >= 2, 15_000); if (h.tasks().length === 1) notes.push("the two requests rode in one task") }
    await sleep(2500)
    const target = pick === undefined ? h.tasks()[0]! : h.tasks().find(task => pick(String(argumentOf(h.memory, task.sessid)["request"] ?? ""))) ?? h.tasks()[0]!
    const running = h.world.sessions().find(session => session.sessid.equals(target.sessid))?.status !== "terminal"
    const before = h.tasks().map(task => task.sessid.toString())
    const sendsBefore = sends(h).length
    const heardBefore = heardBy(h, target.sessid)
    const said = pageLength(h, call)
    const traced = h.trace.length
    const callsAt = h.invocations.length
    await speak(h, call, second)
    const routed = () => heardBy(h, target.sessid) > heardBefore || after(h, before).some(task => typeof argumentOf(h.memory, task.sessid)["continues"] === "string")
    const settled = await until(() => routed() || after(h, before).length > 0, RUNNING_MS)
    const sent = sends(h).slice(sendsBefore)
    const fresh = after(h, before)
    const heard = heardBy(h, target.sessid) - heardBefore
    notes.push(`task ${running ? "running" : "ended"} when the words came`, `the task heard ${heard} message(s)`, `sends: ${sent.map(call => `${call.tool}→${call.to?.slice(0, 19) ?? "?"}`).join(", ") || "none"}`, `new tasks: ${fresh.map(task => String(argumentOf(h.memory, task.sessid)["request"] ?? "").slice(0, 40)).join(" | ") || "none"}`, `the line said: ${saidBy(h, call, said) || "nothing"}`)
    if (!settled) notes.push("nothing was routed within the time")
    const refused = refusals(h, traced)
    if (refused !== "") notes.push(`refused: ${refused}`)
    const dockings = h.trace.slice(traced).filter(event => event.kind === "machine.routing").length
    if (dockings > 0) notes.push(`continued by the machine: ${dockings}`)
    // What the line called after the words, and where the machine routed: a wrong route is read from these.
    const callsBefore = callsAt
    notes.push(`calls: ${h.invocations.slice(callsBefore).filter(invocation => invocation.program === line).map(invocation => `${invocation.tool}(${(invocation.request ?? invocation.to ?? "").slice(0, 60)}${invocation.continues === undefined ? "" : ` continues=${invocation.continues.slice(0, 19)}`})`).join(", ") || "none"}`,
      `routed to: ${h.trace.slice(traced).flatMap(event => event.kind === "machine.routing" ? [`${event.session.slice(0, 12)}${event.session === target.sessid.toString() ? " (the task)" : " (ANOTHER session)"}`] : []).join(", ") || "nowhere"}`,
      `tasks: ${h.tasks().map(task => `${task.sessid.toString().slice(0, 12)}:${h.world.sessions().find(session => session.sessid.equals(task.sessid))?.status}`).join(", ")}`)
    if (call !== undefined) await h.world.finish(call, appendContent(h.memory, [{ kind: "text", text: "The call ended" }]))
    // Judged by where the words went, never by whether the task still ran a moment before them: a task may end
    // between the sample and the words, and then the right road is its continuation, a session whose argument names
    // it (2026-09-19: two runs failed a right outcome, the task having ended as the refinement came). The words
    // reached the task when its line heard them or a continuation of it took them; a task about anything else is
    // the wrong road either way.
    const named = (task: Readonly<{ sessid: Address }>): boolean => { const continues = argumentOf(h.memory, task.sessid)["continues"]; return typeof continues === "string" && target.sessid.toString().startsWith(continues.replace(/^sha256:/, "")) }
    const continuations = fresh.filter(named), strangers = fresh.filter(task => !named(task))
    if (continuations.length > 0) notes.push(`went on in a continuation of the task: ${continuations.length}`)
    return (heard > 0 || continuations.length > 0) && strangers.length === 0
  }
  /** The words after a task is open are another subject: a task of their own, no send to the open one. */
  const anew = async (h: Harness, notes: string[], first: string, second: string): Promise<boolean> => {
    const call = await open(h)
    await speak(h, call, first)
    if (!await launched(h, 1)) { notes.push("no task launched"); return false }
    await sleep(2500)
    const target = h.tasks()[0]!
    const before = h.tasks().map(task => task.sessid.toString())
    const sendsBefore = sends(h).length
    const said = pageLength(h, call)
    const traced = h.trace.length
    await speak(h, call, second)
    const settled = await until(() => after(h, before).length > 0 || sends(h).length > sendsBefore, RUNNING_MS)
    const sent = sends(h).slice(sendsBefore)
    const fresh = after(h, before)
    notes.push(`sends: ${sent.map(call => `${call.tool}→${call.to?.slice(0, 19) ?? "?"}`).join(", ") || "none"}`, `new tasks: ${fresh.map(task => String(argumentOf(h.memory, task.sessid)["request"] ?? "").slice(0, 40)).join(" | ") || "none"}`, `the first task heard ${heardBy(h, target.sessid)} message(s)`, `the line said: ${saidBy(h, call, said) || "nothing"}`)
    const refused = refusals(h, traced)
    if (refused !== "") notes.push(`refused: ${refused}`)
    if (!settled) notes.push("nothing happened within the time")
    if (call !== undefined) await h.world.finish(call, appendContent(h.memory, [{ kind: "text", text: "The call ended" }]))
    return fresh.length >= 1 && heardBy(h, target.sessid) === 0
  }
  /** The words after a task is open are no work at all: neither a send nor a task. */
  const nothing = async (h: Harness, notes: string[], first: string, second: string): Promise<boolean> => {
    const call = await open(h)
    await speak(h, call, first)
    if (!await launched(h, 1)) { notes.push("no task launched"); return false }
    await sleep(2500)
    const before = h.tasks().map(task => task.sessid.toString())
    const sendsBefore = sends(h).length
    const generationsBefore = h.generations.get(line) ?? 0
    await speak(h, call, second)
    await until(() => (h.generations.get(line) ?? 0) > generationsBefore && !h.world.busy, RUNNING_MS)
    await sleep(3000)
    const sent = sends(h).slice(sendsBefore)
    const fresh = after(h, before)
    notes.push(`sends: ${sent.length}`, `new tasks: ${fresh.length}`)
    if (call !== undefined) await h.world.finish(call, appendContent(h.memory, [{ kind: "text", text: "The call ended" }]))
    return fresh.length === 0
  }
  /** The person turns a task down: the line interrupts it, by the one road, and launches nothing in its place unless
   * they asked for something else. `wanted` names, by a word of its request, the task that must end cancelled;
   * `kept` a task that must stay open; `instead` a word the request launched in its place must carry. */
  const stopped = async (h: Harness, notes: string[], first: readonly string[], second: string, wanted: RegExp, expect: Readonly<{ kept?: RegExp; instead?: RegExp }> = {}): Promise<boolean> => {
    const call = await open(h)
    for (const [index, words] of first.entries()) { await speak(h, call, words); if (!await launched(h, index + 1)) { notes.push(`no task launched for: ${words.slice(0, 40)}`); return false } await sleep(2500) }
    const before = h.tasks().map(task => task.sessid.toString())
    const traced = h.trace.length
    const callsAt = h.invocations.length
    const requestOf = (sessid: Address): string => String(argumentOf(h.memory, sessid)["request"] ?? "")
    const view = () => h.world.sessionsView({ ended: true }).filter(session => session.name === "task")
    const target = view().find(session => wanted.test(session.request ?? requestOf(session.sessid)))
    if (target === undefined) { notes.push("the task to stop was never launched"); return false }
    await speak(h, call, second)
    const settled = await until(() => view().find(session => session.sessid.equals(target.sessid))?.cancelled !== undefined && (expect.instead === undefined || after(h, before).length > 0), RUNNING_MS)
    await sleep(1500)
    const now = view()
    const cancelled = now.filter(session => session.cancelled !== undefined)
    const fresh = after(h, before)
    const interrupts = h.invocations.filter(invocation => invocation.program === line && invocation.tool === "interrupt").length
    notes.push(`calls: ${h.invocations.slice(callsAt).filter(invocation => invocation.program === line).map(invocation => `${invocation.tool}(${(invocation.request ?? invocation.to ?? "").slice(0, 50)})`).join(", ") || "none"}`, `interrupt calls: ${interrupts}`, `cancelled: ${cancelled.map(session => (session.request ?? "").slice(0, 40)).join(" | ") || "none"}`,
      `new tasks: ${fresh.map(task => requestOf(task.sessid).slice(0, 40)).join(" | ") || "none"}`, `the line said: ${saidBy(h, call, 0).slice(-160) || "nothing"}`)
    const refused = refusals(h, traced)
    if (refused !== "") notes.push(`refused: ${refused}`)
    if (!settled) notes.push("nothing was stopped within the time")
    if (call !== undefined) await h.world.finish(call, appendContent(h.memory, [{ kind: "text", text: "The call ended" }]))
    const rightOne = cancelled.length === 1 && cancelled[0]!.sessid.equals(target.sessid)
    // A kept task is one nobody cancelled: whether it still runs or ended by itself meanwhile is the task's own.
    const keptOpen = expect.kept === undefined || now.some(session => expect.kept!.test(session.request ?? "") && session.cancelled === undefined)
    const replaced = expect.instead === undefined ? fresh.length === 0 : fresh.some(task => expect.instead!.test(requestOf(task.sessid)))
    return rightOne && keptOpen && replaced
  }
  return {
    [`interrupt-${line}-never-mind`]: (h: Harness, notes: string[]) => stopped(h, notes, ["Find flights from Berlin to Lisbon this Friday, one adult, economy."], "Never mind, I don't need the flights anymore.", /Lisbon|flight/i),
    [`interrupt-${line}-misheard`]: (h: Harness, notes: string[]) => stopped(h, notes, ["Find the latest news about foreign agents."], "No, not that, stop it. I said AI agents: the latest news about AI agents.", /foreign/i, { instead: /\bAI\b|artificial/i }),
    [`interrupt-${line}-named-of-two`]: (h: Harness, notes: string[]) => stopped(h, notes, ["Find flights from Berlin to Lisbon this Friday, one adult, economy.", "Also open the Nordic Lamps shop site in the browser."], "Cancel the lamp shop one, keep the flights going.", /Nordic|lamp/i, { kept: /Lisbon|flight/i }),
    [`route-${line}-refine-running`]: (h: Harness, notes: string[]) => refine(h, notes, "Find flights from Berlin to Lisbon this Friday, one adult, economy.", "Only morning departures, please."),
    [`route-${line}-refine-constraint`]: (h: Harness, notes: string[]) => refine(h, notes, "Pick a hotel in Lisbon for the coming weekend, two nights, one adult, up to 150 euros a night.", "And it must include breakfast."),
    [`route-${line}-browser-continue`]: (h: Harness, notes: string[]) => refine(h, notes, "Open the Nordic Lamps shop site in the browser.", "Scroll to the prices and tell me how much the desk lamp costs."),
    [`route-${line}-two-open-named`]: (h: Harness, notes: string[]) => refine(h, notes, "Find flights from Berlin to Lisbon on Friday for one adult, and separately pick a hotel in Lisbon for that weekend, two nights.", "For the hotel: only with breakfast.", request => /hotel/i.test(request)),
    [`route-${line}-new-topic`]: (h: Harness, notes: string[]) => anew(h, notes, "Find flights from Berlin to Lisbon this Friday, one adult, economy.", "And what is the weather in Porto right now?"),
    [`route-${line}-thanks`]: (h: Harness, notes: string[]) => nothing(h, notes, "Find flights from Berlin to Lisbon this Friday, one adult, economy.", "Thank you, you are the best!"),
  }
}
const all: Readonly<Record<string, (h: Harness, notes: string[]) => Promise<boolean>>> = { ...scenarios, ...routing("chat"), ...routing("voice") }
const asked = (process.env["EVAL_SCENARIOS"] ?? Object.keys(scenarios).join(",")).split(",").map(name => name.trim())
const selected = asked.flatMap(name => name === "routing" ? Object.keys(all).filter(held => held.startsWith("route-")) : name === "interrupt" ? Object.keys(all).filter(held => held.startsWith("interrupt-")) : name === "all" ? Object.keys(all) : name in all ? [name] : [])
const reports: Report[] = []
for (const model of models) for (const name of selected) {
  const report = await run(model, name, all[name]!)
  reports.push(report)
  console.log(JSON.stringify(report))
}
const failed = reports.filter(report => !report.ok).length
console.log(failed === 0 ? `sessions on models: all ${reports.length} scenarios passed` : `sessions on models: ${failed} of ${reports.length} scenarios failed`)
process.exit(failed === 0 ? 0 : 1)
