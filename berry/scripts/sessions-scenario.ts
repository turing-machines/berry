import { setImmediate } from "node:timers/promises"
import { Machine, type MachineTrace } from "../machine.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { World } from "../world/world.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Context, Generation } from "../model.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { contextDescriptorData, readContextDescriptor, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { MessageTool, SEND_DEFINITION } from "../world/message-tool.ts"
import { InterruptTool, INTERRUPT_DEFINITION } from "../world/interrupt-tool.ts"
import { AssistantSessions } from "../composition/assistant-sessions.ts"
import { SESSIONS_VIA } from "../composition/assistant-delivery.ts"
import { Speaking } from "../composition/speaking.ts"
import { Routing } from "../composition/routing.ts"
import { Completion } from "../composition/completion.ts"
import type { RoutingAsk } from "../machine.ts"
import { classifierQuestions } from "../model.ts"
import { Conversation } from "../server/conversation.ts"

/** One generation of one session: which program, which session, what it sees. */
export type Turn = Readonly<{ name: string; sessid: Address; context: Context }>
export type Script = (turn: Turn) => Generation | Promise<Generation>

/** A session that waits for its next input. */
export const parked: Generation = Object.freeze({ items: [], finishReason: "yield" })
/** A conversation that speaks and keeps listening. */
export const spoken = (text: string): Generation => ({ items: [{ kind: "text", text }], finishReason: "yield" })
export const tick = async (): Promise<void> => { await setImmediate(); await setImmediate() }
export const until = async (condition: () => boolean, rounds = 3000): Promise<void> => {
  for (let n = 0; n < rounds; n++) { if (condition()) return; await tick() }
  throw new Error("the scenario did not reach the expected state")
}
export const words = (context: Context): string => JSON.stringify(context.messages)
/** Every sessid a launch receipt in the window names, whole or short as the window spells it. */
export const launched = (context: Context): string[] => [...words(context).matchAll(/\\"sessid\\":\\"(sha256:[0-9a-f]+)\\"/g)].map(match => match[1]!)
/** Whether a session's result reached this line as the host's delivery. */
export const heardResult = (context: Context): boolean =>
  context.messages.some(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === SESSIONS_VIA)
/** The results delivered to this line, their words: the machine value's text, the same value the chat line gets. */
export const heardResults = (context: Context): string[] =>
  context.messages.flatMap(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === SESSIONS_VIA
    ? message.content.flatMap(part => {
      if (part.kind === "text") return [part.text]
      if (part.kind !== "data" || part.mediaType !== "application/json") return []
      const value = decodeJson(part.data)
      return isJsonObject(value) && typeof value["text"] === "string" ? [value["text"]] : []
    }) : [])
/** Whether another computation's message stands in the window. */
export const messaged = (context: Context): boolean =>
  context.messages.some(message => message.role === "user" && message.content.some(part => part.kind === "text" && part.text.startsWith("Message from another computation")))
export const messages = (context: Context): number =>
  context.messages.filter(message => message.role === "user" && message.content.some(part => part.kind === "text" && part.text.startsWith("Message from another computation"))).length

/** The task program's parameters as the seed declares them: a request, references it rests on, a session it continues. */
export const TASK_PARAMETERS: Readonly<Record<string, Json>> = { type: "object", additionalProperties: false, required: ["request"],
  properties: { request: { type: "string" }, context: { type: "array", items: { type: "string" } }, continues: { type: "string" } } }

export type Scenario = Awaited<ReturnType<typeof scenario>>

/** The routing's question as the seed asks it, for a scenario's routing program. */
const ROUTING_QUESTIONS: Readonly<Record<string, Json>> = {
  route: { type: "choice", instructions: "The task the request goes on with, by its slot, or new.", criteria: { first: "It goes on with the first task.", second: "It goes on with the second task.", third: "It goes on with the third task.", fourth: "It goes on with the fourth task.", new: "It is work of its own." } },
}
/** The speaking's questions as the seed asks them, for a scenario's speaking program. */
const SPEAKING_QUESTIONS: Readonly<Record<string, Json>> = {
  now: { type: "noul", instructions: "Berry should speak these words right now.", criteria: { true: "The people paused or asked for them.", false: "The people are mid-exchange." } },
  urgency: { type: "score", instructions: "How long the words can wait.", criteria: ["Until the call ends.", "Until the next pause.", "Soon.", "Now."] },
}

/** The completion's questions as the seed asks them, for a scenario's completion program: `covered` is the good
 * side, every other a defect, and a finding is worded by the criterion of the side the answer fell on. */
const COMPLETION_QUESTIONS: Readonly<Record<string, Json>> = {
  covered: { type: "noul", instructions: "Every part asked for has a trace.", criteria: { true: "Each part can be pointed at.", false: "A part asked for has no trace." } },
  claimed: { type: "noul", instructions: "The return states an act the record does not show.", criteria: { true: "An act said done stands nowhere in the record.", false: "Every act said done stands." } },
  unfinished: { type: "noul", instructions: "The return says the work is still going on." },
}

/** A machine with the three programs of the doctrine, chat, voice and task, each a session when it runs, the message
 * and launch tools, and the sessions owner delivering every ending; the script plays every model. */
export async function scenario(script: Script, options: Readonly<{ maxSteps?: number; maxSessions?: number; inputTimeoutMs?: number; now?: () => string; speaking?: Readonly<{ tickMs?: number; holdMs?: number; timeoutMs?: number }>; routing?: Readonly<{ threshold?: number; timeoutMs?: number; liveTimeoutMs?: number; live?: (line: Address) => boolean }>; completion?: Readonly<{ threshold?: number; timeoutMs?: number; living?: () => readonly Readonly<{ process: string; command?: string }>[]; stands?: (path: string) => boolean }> }> = {}) {
  const memory = volatileMemory(), heads = new VolatileHead()
  const tools = [toolDefinitionAddress(memory, SEND_DEFINITION), toolDefinitionAddress(memory, INTERRUPT_DEFINITION)]
  const descriptor = (name: string, others: readonly Address[] = [], parameters: Readonly<Record<string, Json>> = { type: "object" }, session = false, questions?: Readonly<Record<string, Json>>) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    const edges = edgeSet([system, ...(questions === undefined ? tools : []), ...others])
    return memory.append(contextDescriptorData({ name, description: name, parameters, ...(session ? { session: true as const } : {}), ...(questions === undefined ? {} : { model: { class: "classifier" as const, role: "classifier" }, questions: classifierQuestions(questions) }) }, edges.findIndex(edge => edge.equals(system))), edges)
  }
  // The task declares itself a session: however a conversation invokes it, it runs as one.
  const task = descriptor("task", [], TASK_PARAMETERS, true)
  const voice = descriptor("voice", [task])
  // The speaking, when the scenario asks for it: a program of the classifier class the machine runs by its name, its
  // classifier played by the script as words spelling the answers.
  const speakingProgram = options.speaking === undefined ? undefined : descriptor("speaking", [], { type: "object" }, false, SPEAKING_QUESTIONS)
  // The routing, when the scenario asks for it: the machine asks it at the task's door, the script plays the classifier.
  const routingProgram = options.routing === undefined ? undefined : descriptor("routing", [], { type: "object" }, false, ROUTING_QUESTIONS)
  let routing: Routing | undefined
  // The completion, when the scenario asks for it: the machine asks it when a task returns, the script plays the classifier.
  const completionProgram = options.completion === undefined ? undefined : descriptor("completion", [], { type: "object" }, false, COMPLETION_QUESTIONS)
  const main = descriptor("chat", [task, voice])
  const turns: Turn[] = []
  let sessions!: AssistantSessions
  const trace: (MachineTrace | ProcessorTrace)[] = []
  const machine: Machine = new Machine({ memory, heads, own: target => sessions !== undefined && sessions.hidden(target), resultBytes: 16_000, maxSessions: options.maxSessions ?? 64, inputTimeoutMs: options.inputTimeoutMs ?? 30_000,
    tools: [new MessageTool(async (...args) => (await machine.send(...args))),
      // The line's word for the one road that interrupts, wired as the composition wires it.
      new InterruptTool(async (invocation, session, reason) => {
        const interrupted = await sessions.interrupt(session, { by: reference(machine.identityOf(invocation.request)), ...(reason === undefined ? {} : { reason }) })
        return appendValue(memory, { sessid: reference(session), interrupted, ...(interrupted ? { ended: "cancelled" } : {}) })
      })],
    ...(routingProgram === undefined ? {} : { routing: (ask: RoutingAsk) => routing === undefined ? Promise.resolve(undefined) : routing.choose(ask) }),
    model: (target, registers) => ({ generate: context => {
      const turn: Turn = { name: readContextDescriptor(memory, target).name, sessid: registers.sessid, context }
      turns.push(turn)
      return Promise.resolve(script(turn))
    } }),
    observe: event => { trace.push(event) },
  })
  await machine.start(exportBundle(memory, main), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: options.maxSteps ?? 400 })
  const speaking = speakingProgram === undefined ? undefined : new Speaking(memory, () => world, speakingProgram, undefined, options.speaking)
  routing = routingProgram === undefined ? undefined : new Routing(memory, () => world, routingProgram, undefined, options.routing)
  // The owners of endings as a life of the process makes them: a restart is a new completion and a new registry over
  // the same record, nothing of the old ones' memory carried over.
  const born = (): Readonly<{ completion: Completion | undefined; sessions: AssistantSessions }> => {
    const completion = completionProgram === undefined ? undefined : new Completion(memory, () => world, completionProgram, undefined, options.completion)
    return { completion, sessions: new AssistantSessions(memory, () => world, { chat: main, voice, task, classifications: [speakingProgram, routingProgram, completionProgram].filter((target): target is Address => target !== undefined), summaries: {} }, { ...(speaking === undefined ? {} : { speaking }), ...(completion === undefined ? {} : { completion }), now: options.now ?? (() => "2026-09-18T15:00:00.000Z") }) }
  }
  let life = born()
  sessions = life.sessions
  sessions.start()
  const reborn = (): void => { sessions.stop(); life = born(); sessions = life.sessions; sessions.start() }
  const delivered = () => new Conversation(world).page(world.head).messages.filter(message => message.role === "assistant" && message.origin?.via === SESSIONS_VIA)
  const close = async () => { sessions.stop(); speaking?.close(); await world.shutdown() }
  const startCall = (argument: Readonly<Record<string, Json>> = {}) => world.launch(voice, appendValue(memory, argument))
  const hangUp = (call: Address) => world.finish(call, appendContent(memory, [{ kind: "text", text: "The call ended" }]))
  const settled = () => until(() => !world.busy)
  /** The person's words in the chat, accepted and the run resumed without waiting for it: a run ends only when no
   * session waits for input, and a conversation waits as long as it stands. */
  const say = async (text: string): Promise<void> => { await world.accept([{ kind: "text", text }]); void world.resume().catch(() => undefined) }
  return { memory, machine, world, get sessions() { return sessions }, get completion() { return life.completion }, reborn, speaking, routing, task, voice, main, turns, trace, delivered, close, startCall, hangUp, settled, say, launch: (request: string) => ScriptedModel.call("task", { request }) }
}

/** A small deterministic generator, so a run with a seed replays exactly. */
export const random = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

export type StressReport = Readonly<{ seed: number; tasks: number; calls: number; ok: boolean; failures: readonly string[]; generations: number; mainGenerations: number; delivered: number; continued: number }>

/** Many sessions, all different, at once: the chat launches its tasks in one breath, every call launches one of its own
 * while the person keeps talking to it, some tasks are refined while they wait and some are continued after they
 * ended, and every ending must reach exactly the lines it belongs to, once, while the chat never generates unasked. */
export async function stress(seed: number, taskCount: number, callCount: number): Promise<StressReport> {
  const rng = random(seed)
  const failures: string[] = []
  const refined = new Set<string>(), continuedTasks = new Set<string>()
  const waits = new Map<string, number>()
  let mainInputs = 0, mainGenerations = 0, refinementsSent = false
  const f = await scenario(turn => {
    if (turn.name === "chat") {
      mainGenerations++
      if (mainInputs === 1 && !launched(turn.context).length) return ScriptedModel.bundle(...Array.from({ length: taskCount }, (_, at) => ({ tool: "task", args: { request: `Main task ${at + 1}` } })))
      if (mainInputs === 1) return ScriptedModel.say("Underway")
      // The person's second word: refine the tasks still waiting, continue the ones that ended, once.
      if (mainInputs === 2 && !refinementsSent) {
        refinementsSent = true
        const targets = [...refined, ...continuedTasks]
        if (targets.length === 0) return ScriptedModel.say("Refinements sent")
        return ScriptedModel.bundle(...targets.map(sessid => ({ tool: "send", args: { to: sessid, value: `Also cover ${sessid.slice(7, 13)}` } })))
      }
      return ScriptedModel.say("Refinements sent")
    }
    if (turn.name === "voice") {
      const results = heardResults(turn.context)
      if (results.length) return spoken(`Heard: ${results.join(" / ")}`)
      if (!launched(turn.context).length && /Ask the call/.test(words(turn.context))) return ScriptedModel.call("task", { request: `Call task ${turn.sessid.toString().slice(0, 6)}` })
      if (launched(turn.context).length) return spoken("Underway, I will tell you")
      return parked
    }
    // A task: some wait for a refinement first, some answer at once; a continued one answers at once.
    const request = /"request":"([^"]*)"/.exec(turn.context.argument?.text ?? "")?.[1] ?? "unknown"
    const continues = /"continues"/.test(turn.context.argument?.text ?? "")
    const key = reference(turn.sessid)
    if (!continues && !waits.has(key)) waits.set(key, rng() < 0.4 ? 1 : 0)
    if (!continues && (waits.get(key) ?? 0) > 0 && !messaged(turn.context)) { refined.add(key); return parked }
    return ScriptedModel.say(`Result of ${request}${continues ? " (continued)" : ""}${messaged(turn.context) && !continues ? " with the refinement" : ""}`)
  })
  try {
    const calls: Address[] = []
    for (let at = 0; at < callCount; at++) calls.push(await f.startCall({ conversation: {} }))
    mainInputs = 1
    await f.say("Start everything")
    for (const call of calls) await f.world.acceptTo(call, [{ kind: "text", text: "Ask the call for its task" }])
    // Every task that answered at once has been delivered; the ones waiting for a refinement still stand, and so do
    // the calls, so the world stays busy: nothing waits for it to settle.
    await until(() => f.turns.filter(turn => turn.name === "task").length >= taskCount + callCount)
    await until(() => f.delivered().length >= taskCount + callCount - refined.size)
    const before = f.delivered().length
    // Half of the ended main tasks are continued by the person's next word, and the waiting ones are refined.
    for (const message of f.delivered()) {
      const link = /\(session:(sha256:[0-9a-f]{64})\)/.exec(message.content.map(part => part.kind === "text" ? part.text : "").join(""))?.[1]
      if (link !== undefined && /Main task/.test(message.content.map(part => part.kind === "text" ? part.text : "").join("")) && rng() < 0.5) continuedTasks.add(link)
    }
    mainInputs = 2
    await f.say("Refine and continue")
    await until(() => f.delivered().length >= before + refined.size + continuedTasks.size)
    await until(() => f.turns.filter(turn => turn.name === "voice" && heardResults(turn.context).length > 0).length >= callCount)
    for (const call of calls) await f.hangUp(call)
    await f.settled()
    await f.sessions.deliver()
    const delivered = f.delivered()
    const expected = taskCount + callCount + continuedTasks.size
    if (delivered.length !== expected) failures.push(`delivered ${delivered.length} endings, expected ${expected}`)
    const ids = new Set(delivered.map(message => message.address ?? JSON.stringify(message.content)))
    if (ids.size !== delivered.length) failures.push("an ending was delivered twice")
    const texts = delivered.map(message => message.content.map(part => part.kind === "text" ? part.text : "").join(""))
    for (let at = 1; at <= taskCount; at++) if (!texts.some(text => text.includes(`Result of Main task ${at}`) && text.includes(`[Main task ${at}](session:sha256:`))) failures.push(`main task ${at} has no delivery with its link`)
    if (texts.filter(text => text.includes("(continued)")).length !== continuedTasks.size) failures.push(`continued ${texts.filter(text => text.includes("(continued)")).length} tasks, expected ${continuedTasks.size}`)
    if (texts.filter(text => text.includes("with the refinement")).length !== refined.size) failures.push(`refined ${texts.filter(text => text.includes("with the refinement")).length} tasks, expected ${refined.size}`)
    const heard = f.turns.filter(turn => turn.name === "voice" && /^Heard:/.test(String((turn.context.messages.at(-1) as { content?: unknown })?.content ?? "")) || turn.name === "voice" && heardResults(turn.context).length > 0)
    if (callCount > 0 && new Set(heard.map(turn => turn.sessid.toString())).size !== callCount) failures.push(`${new Set(heard.map(turn => turn.sessid.toString())).size} of ${callCount} calls heard their task's result`)
    if (mainGenerations > 4) failures.push(`main generated ${mainGenerations} times for two inputs`)
    const open = f.world.sessions().slice(1).filter(session => session.status !== "terminal")
    if (open.length !== 0) failures.push(`${open.length} sessions still open at the end`)
    const observed = f.turns.some(turn => turn.name === "chat" && /\*\*Sessions open on this machine\.\*\* [^\n"]*task sha256:[0-9a-f]{12}/.test(words(turn.context)))
    if (taskCount > 0 && !observed) failures.push("main never observed its open tasks")
    return { seed, tasks: taskCount, calls: callCount, ok: failures.length === 0, failures, generations: f.turns.length, mainGenerations, delivered: delivered.length, continued: continuedTasks.size }
  } finally { await f.close() }
}
