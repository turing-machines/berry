import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { VoiceCalls, type LiveModels } from "../composition/voice-calls.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { importBundle } from "../memory/bundle.ts"
import { line } from "../processor/registers.ts"
import { readFileSync } from "node:fs"
import { voiceCallHistory } from "../composition/voice-call-history.ts"
import { AssistantSessions } from "../composition/assistant-sessions.ts"
import { Machine } from "../machine.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Context, Generation, LiveEvent, LiveOptions, LiveSession, Model } from "../model.ts"
import { LiveFault } from "../model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { parseReference } from "../processor/references.ts"
import { MessageTool, SEND_DEFINITION } from "../world/message-tool.ts"
import { World } from "../world/world.ts"
import { Composition, FileSystem, ModelCatalog } from "./fixtures/live-models.ts"

const tick = async () => { await setImmediate(); await setImmediate() }
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}
const parked: Generation = { items: [], finishReason: "yield" }

class TestLiveSession implements LiveSession {
  readonly rate = { input: 16_000, output: 24_000 }
  readonly options: LiveOptions
  closed = 0
  turns = 0
  generations: Context[] = []
  respond: (context: Context) => Promise<Generation> = async () => ({ ...parked, usage: { input: 20, output: 1 } })
  constructor(options: LiveOptions) { this.options = options }
  input(): void {}
  close(): void { this.closed++; this.options.onEvent({ kind: "end" }) }
  generate(context: Context): Promise<Generation> {
    this.turns++
    this.generations.push(context)
    return this.respond(context)
  }
}

test("a client attaches to an already invoked voice routine without launching a second one", { timeout: 5000 }, async t => {
  let opens = 0
  let live!: TestLiveSession
  const replies: Context[] = []
  const f = await fixture({ openLive: async (_name, options) => { opens++; return live = new TestLiveSession(options) } }, { generate: async context => { replies.push(context); return ScriptedModel.say("Your report is ready") } })
  t.after(() => f.world.shutdown())
  const sessid = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await tick()
  assert.equal(opens, 0, "an invocation alone cannot recreate a microphone")
  const call = await f.calls.start({ model: "test", sessid: `sha256:${sessid}`, onEvent: () => {} })
  await call.ready
  assert.equal(call.sessid, `sha256:${sessid}`)
  assert.equal(f.world.sessions().length, 2)
  await live.options.onInput("We agreed to publish on Monday")
  await tick()
  await call.close()
  await f.world.resume()
  assert.equal(opens, 1)
  assert.equal(f.summaries().length, 1)
  assert.ok(f.world.trace().events.some(({ event }) => event.kind === "input" && event.origin?.via === "runtime:return" && event.wake === false), "the summary's words reach the chat as evidence that wakes nothing")
  assert.ok(!replies.some(context => context.messages.some(message => message.role === "user" && message.origin?.via === "runtime:return" && message.content.some(part => part.kind === "text" && part.text.includes("Call summary")))), "the chat is not woken to say the summary again")
  const before = f.world.head
  await tick()
  await assert.rejects(f.calls.start({ model: "test", sessid: `sha256:${sessid}`, onEvent: () => {} }), /open voice invocation/)
  assert.ok(f.world.head.equals(before))
})

const fixture = async (models?: LiveModels, rootModel: Model = { generate: async () => ScriptedModel.say("Parent ready") }) => {
  const memory = volatileMemory()
  const send = appendValue(memory, SEND_DEFINITION)
  const descriptor = (name: string) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    const edges = edgeSet([system, send])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
  }
  const root = descriptor("root")
  const voiceSource = parseSourceBlock(readFileSync(new URL("../seed/voice/voice.md", import.meta.url), "utf8"), "voice/voice.md")
  const summarySource = parseSourceBlock(readFileSync(new URL("../seed/voice-summary.md", import.meta.url), "utf8"), "voice-summary.md")
  const sources = new Map([...voiceSource.map(item => ({ ...item, body: "Voice", sourcePath: "voice/voice.md" })), ...summarySource.map(item => ({ ...item, sourcePath: "voice-summary.md" }))].map(item => [item.name, item]))
  const offered = seedOffer(sources, [{ definition: SEND_DEFINITION }])
  const voice = importBundle(memory, compileSeed(sources, "voice", offered))
  const voiceSummary = importBundle(memory, compileSeed(sources, "voice-summary", offered))
  let calls!: VoiceCalls
  let registry!: AssistantSessions
  const heads = new VolatileHead()
  const machine: Machine = new Machine({ memory, heads, resultBytes: 16_000,
    // The machine hides the registry's own sessions from every view, as the composition has it hide them.
    own: target => registry !== undefined && registry.hidden(target),
    tools: [new MessageTool(async (...args) => (await machine.send(...args)))],
    model: (target, registers) => calls.select(target, registers) ?? (target.equals(voiceSummary) ? { generate: async () => {
      const file = memory.append(Buffer.from("# Call summary"), [])
      return { ...ScriptedModel.say(`Call summary [Call summary](sha256:${file})`), made: [file.toString()] }
    } } : rootModel),
  })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  calls = new VoiceCalls(memory, world, voice, models, undefined, voiceSummary)
  registry = new AssistantSessions(memory, () => world, { chat: root, voice, summaries: [] })
  const summaries = () => world.sessions().flatMap(session => line(memory, session.head, undefined, "computation").flatMap(({ event }) => event.kind !== "output" ? [] : event.items.flatMap(item => item.kind === "invoke" && item.tool.equals(voiceSummary)
    ? [JSON.parse(new TextDecoder().decode(memory.get(item.argument)!.data())) as { history: { kind: string; source?: string; wake?: false; content?: { kind: string; text?: string }[]; items?: { kind: string; text?: string }[] }[] }] : [])))
  return { memory, world, calls, machine, heads, root, voice, summaries, registry }
}

test("call setup retains an explicit bounded Unicode excerpt of an oversized recent message", { timeout: 5000 }, async () => {
  const text = 'Report: 🌍 "\\\n'.repeat(2000)
  const f = (await fixture(undefined, { generate: async () => ScriptedModel.say(text) }))
  try {
    await f.world.input([{ kind: "text", text: "Read the report" }])
    const history = voiceCallHistory(f.memory, f.machine.head, () => false)
    assert.equal(history.truncated, true)
    assert.equal(history.messages.length, 1)
    const message = history.messages[0]!
    assert.equal(message.truncated, true)
    assert.ok(message.text.length > 100)
    assert.ok(text.startsWith(message.text))
    assert.equal(Buffer.from(message.text).toString("utf8"), message.text)
    assert.ok(Buffer.byteLength(JSON.stringify(message)) <= 6500)
  } finally { await f.world.shutdown() }
})

test("the person's words in a call wake the call alone: a fresh root that never spoke stays as it stands", { timeout: 5000 }, async () => {
  let rootTurns = 0
  const sessions: TestLiveSession[] = []
  const f = await fixture({ openLive: async (_name, options) => { const session = new TestLiveSession(options); sessions.push(session); return session } },
    { generate: async () => { rootTurns++; return ScriptedModel.say("Chat") } })
  try {
    const call = await f.calls.start({ model: "test", onEvent: () => {} })
    await call.ready
    await tick()
    sessions[0]!.respond = async () => ({ items: [{ kind: "text", text: "Hearing you" }], finishReason: "yield" })
    await sessions[0]!.options.onInput("Are you there?")
    for (let n = 0; n < 20; n++) await tick()
    assert.equal(rootTurns, 0, "words into the call session are the call's: the root is not woken by them")
    assert.ok(sessions[0]!.turns >= 1, "the call answered them")
    await call.close()
    assert.equal(f.machine.sessionsView({ ended: true }).find(session => `sha256:${session.sessid}` === call.sessid)?.status, "terminal", "the call's session ends at the hangup, before any report is written")
    for (let n = 0; n < 20; n++) await tick()
    assert.equal(rootTurns, 0, "the returned summary is the person's message as it stands: the initiating chat is not woken to say it again")
    assert.ok(f.world.trace().events.some(({ event }) => event.kind === "input" && event.origin?.via === "runtime:return" && event.wake === false), "and it reached the chat as evidence")
  } finally { await f.world.shutdown() }
})

test("a passage of a hearing still going on is recorded on the call's line and wakes nobody; the hearing's end wakes the call", { timeout: 5000 }, async () => {
  const sessions: TestLiveSession[] = []
  const f = await fixture({ openLive: async (_name, options) => { const session = new TestLiveSession(options); sessions.push(session); return session } })
  try {
    const call = await f.calls.start({ model: "test", onEvent: () => {} })
    await call.ready
    await tick()
    sessions[0]!.respond = async () => ({ items: [{ kind: "text", text: "Here is what I heard" }], finishReason: "yield" })
    const turns = sessions[0]!.turns
    const before = f.world.head
    await sessions[0]!.options.onInput("The red team takes the third base and holds the ramp.", { passage: true })
    for (let n = 0; n < 20; n++) await tick()
    assert.ok(!f.world.head.equals(before), "the passage stands on the record")
    assert.equal(sessions[0]!.turns, turns, "and asks nobody for an answer")
    await sessions[0]!.options.onInput("What did they just do?")
    for (let n = 0; n < 20; n++) await tick()
    assert.ok(sessions[0]!.turns > turns, "the hearing's end wakes the call")
    await call.close()
  } finally { await f.world.shutdown() }
})

test("redial receives recent chat and spoken history from the graph as setup, without reviving the old frame", { timeout: 5000 }, async () => {
  const sessions: TestLiveSession[] = []
  const f = (await fixture({ openLive: async (_name, options) => { const session = new TestLiveSession(options); sessions.push(session); return session } }))
  try {
    await f.world.input([{ kind: "text", text: "My project is an observatory" }])
    const first = (await f.calls.start({ model: "test", onEvent: () => {} }))
    await first.ready
    await tick()
    // A cast plays in the room: the voice answers it with nothing, before the person's words and after them.
    await sessions[0]!.options.onInput("The red team takes the third base.", { passage: true })
    await sessions[0]!.options.onInput("And holds the ramp.")
    for (let n = 0; n < 20; n++) await tick()
    sessions[0]!.respond = async () => ({ items: [{ kind: "text", text: "We chose the northern site" }], finishReason: "yield" })
    await sessions[0]!.options.onInput("Remember our northern site decision")
    for (let n = 0; n < 20; n++) await tick()
    sessions[0]!.respond = async () => parked
    await sessions[0]!.options.onInput("Maybe the blue team is next.")
    for (let n = 0; n < 20; n++) await tick()
    const line = f.world.sessions().find(session => `sha256:${session.sessid}` === first.sessid)!.head
    assert.match(JSON.stringify(voiceCallHistory(f.memory, line, () => false).messages), /third base.*holds the ramp.*blue team/, "the call's own line keeps everything heard, for whoever reads the call itself")
    await first.close()
    await f.world.resume()
    assert.equal(f.summaries().length, 1, JSON.stringify(f.world.trace().events.flatMap(({ event }) => event.kind === "return" ? decodeContent(f.memory.get(event.value)!).map(part => part.kind === "data" ? new TextDecoder().decode(f.memory.get(part.address)!.data()) : part.text) : [])))
    assert.deepEqual(Object.keys(f.summaries()[0]!), ["history"])
    assert.deepEqual(f.summaries()[0]!.history.filter(event => event.source !== "machine").flatMap(event => (event.kind === "input" ? event.content : event.kind === "output" ? event.items : [])?.flatMap(part => part.kind === "text" ? [part.text] : []) ?? []), ["The red team takes the third base.", "And holds the ramp.", "Remember our northern site decision", "We chose the northern site", "Maybe the blue team is next."],
      "with the words said to the voice and its replies as lines, and what it answered with nothing kept as heard, never as the person's")
    await f.world.resume()
    assert.equal(f.summaries().length, 1, "once")
    await f.world.resume()
    const second = (await f.calls.start({ model: "test", onEvent: () => {} }))
    await second.ready
    const history = sessions[1]!.options.context.argument!.text
    assert.match(history, /observatory/)
    assert.match(history, /northern site decision/)
    assert.match(history, /We chose the northern site/)
    assert.doesNotMatch(history, /third base|holds the ramp|blue team/, "a heard line the voice answered with nothing is no turn of the person's in the next call")
    assert.notEqual(first.sessid, second.sessid)
    assert.equal(sessions[1]!.options.maxDurationMs, undefined, "ordinary calls have no artificial timer")
    await second.close()
    await f.world.resume()
    assert.equal(f.summaries().length, 1, "a call in which the person said nothing is followed by none")
  } finally { await f.world.shutdown() }
})

test("a passage is heard by its own recorded fact, in the middle of an answered hearing and at the call's tail with no output after it: the summary and the next call's history read it alike", { timeout: 5000 }, async () => {
  const sessions: TestLiveSession[] = []
  const f = (await fixture({ openLive: async (_name, options) => { const session = new TestLiveSession(options); sessions.push(session); return session } }))
  try {
    const first = (await f.calls.start({ model: "test", onEvent: () => {} }))
    await first.ready
    await tick()
    sessions[0]!.respond = async () => ({ items: [{ kind: "text", text: "The ferry leaves at nine" }], finishReason: "yield" })
    // A cast plays on while the person asks: the passage is recorded before the question and the question is answered.
    await sessions[0]!.options.onInput("The harbour pilot boards at dawn.", { passage: true })
    await sessions[0]!.options.onInput("When does the ferry leave?")
    for (let n = 0; n < 20; n++) await tick()
    // The cast goes on to the hangup (phone 2026-09-20: passages of 447 and 1 241 characters, no output after them).
    await sessions[0]!.options.onInput("The tide turns before noon.", { passage: true })
    await sessions[0]!.options.onInput("The pilot leaves the ship at the bar.", { passage: true })
    for (let n = 0; n < 20; n++) await tick()
    const line = f.world.sessions().find(session => `sha256:${session.sessid}` === first.sessid)!.head
    const tail = readEvent(f.memory, line)
    assert.ok(tail.kind === "input" && tail.wake === false, "the call's line ends on a passage, nothing after it to read its speaker off")
    await first.close()
    await f.world.resume()
    assert.deepEqual(f.summaries()[0]!.history.filter(event => event.source !== "machine").flatMap(event => (event.kind === "input" ? event.content : event.kind === "output" ? event.items : [])?.flatMap(part => part.kind === "text" ? [part.text] : []) ?? []), ["The harbour pilot boards at dawn.", "When does the ferry leave?", "The ferry leaves at nine", "The tide turns before noon.", "The pilot leaves the ship at the bar."],
      "all speech reaches the next routine in chronological order")
    assert.deepEqual(f.summaries()[0]!.history.filter(event => event.kind === "input" && event.wake === false).flatMap(event => event.content?.flatMap(part => part.kind === "text" ? [part.text] : []) ?? []), ["The harbour pilot boards at dawn.", "The tide turns before noon.", "The pilot leaves the ship at the bar."], "non-waking passages retain their recorded attribution")
    await f.world.resume()
    const second = (await f.calls.start({ model: "test", onEvent: () => {} }))
    await second.ready
    const history = sessions[1]!.options.context.argument!.text
    assert.match(history, /When does the ferry leave\?/)
    assert.match(history, /The ferry leaves at nine/)
    assert.doesNotMatch(history, /harbour pilot|tide turns|leaves the ship/, "and is no turn of the person's in the next call: one reader names both")
    await second.close()
  } finally { await f.world.shutdown() }
})

test("chat and voice delivery use the same parent and tools; send exposes its payload without another load", { timeout: 5000 }, async () => {
  const task = "Inspect the current project and report the result"
  const contexts: Context[] = []
  let session!: TestLiveSession
  const delivered = deferred<Context>()
  const f = (await fixture({ openLive: async (_name, options) => session = new TestLiveSession(options) }, { generate: async context => {
    contexts.push(context)
    if (context.messages.some(message => message.content.some(part => part.kind === "data" && new TextDecoder().decode(part.data) === JSON.stringify(task)))) delivered.resolve(context)
    return ScriptedModel.say("Acknowledged")
  } }))
  try {
    await f.world.input([{ kind: "text", text: task }])
    const chat = contexts[0]!
    const call = (await f.calls.start({ model: "test", onEvent: () => {} }))
    await call.ready
    await tick()
    let sent = false
    session.respond = async () => sent ? parked : (sent = true, ScriptedModel.call("send", { to: "caller", value: task }))
    await session.options.onInput(task)
    const delegated = await delivered.promise
    assert.equal(delegated.request, chat.request)
    assert.deepEqual(delegated.tools.map(tool => tool.name), chat.tools.map(tool => tool.name))
    assert.ok(delegated.messages.some(message => "source" in message && message.source === "machine" && message.content.some(part => part.kind === "data" && new TextDecoder().decode(part.data) === JSON.stringify(task))))
    await call.close()
  } finally { await f.world.shutdown() }
})

test("voice setup, returned media and load keep file references without uploading binary content or ending the call", { timeout: 5000 }, async t => {
  let session!: TestLiveSession
  const f = await fixture({ openLive: async (_name, options) => session = new TestLiveSession(options) })
  t.after(() => f.world.shutdown())
  const jpeg = new Uint8Array(945_256).fill(0xab)
  jpeg.set([0xff, 0xd8, 0xff])
  const picture = f.memory.append(jpeg, [])
  const json = f.memory.append(Buffer.from('{"sent":true}'), [])
  const text = f.memory.append(Buffer.from("The attachment was sent."), [])
  const sessid = await f.machine.launch(f.voice, appendValue(f.memory, {}))
  await f.machine.inputTo(sessid, [
    { kind: "data", address: picture, mediaType: "image/jpeg", name: "beach.jpg" },
    { kind: "data", address: json, mediaType: "application/json" },
    { kind: "data", address: text, mediaType: "text/plain" },
  ], { source: "machine", wake: false })
  const call = await f.calls.start({ model: "test", sessid: `sha256:${sessid}`, onEvent: () => {} })
  // The session was launched without a run: resuming drives it into the call. The run lasts as long as the call, so
  // it is not awaited; the world's shutdown ends it.
  void f.world.resume().catch(() => undefined)
  await call.ready
  await tick()
  const setup = session.options.context
  const parts = setup.messages.flatMap(message => message.content)
  assert.ok(Buffer.byteLength(JSON.stringify(setup)) < 65_536, "the JPEG cannot inflate setup admission")
  assert.ok(parts.some(part => part.kind === "text" && part.text.includes(`image/jpeg, 945256 bytes, at sha256:${picture}`)))
  assert.ok(parts.some(part => part.kind === "data" && part.address === json.toString()))
  assert.ok(parts.some(part => part.kind === "data" && part.address === text.toString()))

  const loaded = deferred<Context>()
  let asked = false
  session.respond = async context => {
    if (!asked) { asked = true; return ScriptedModel.call("load", { from: `sha256:${picture}` }) }
    if (context.messages.some(message => message.role === "tool")) loaded.resolve(context)
    return parked
  }
  await session.options.onInput("Inspect that attachment")
  const afterLoad = await loaded.promise
  assert.ok(afterLoad.messages.some(message => message.role === "tool" && message.content.some(part => part.kind === "text" && part.text.includes("Contents are not included in this voice call"))))

  const returned = deferred<Context>()
  session.respond = async context => { returned.resolve(context); return parked }
  await f.world.acceptTo(sessid, [
    { kind: "text", text: "The task returned its files." },
    ...["image/jpeg", "audio/wav", "video/mp4", "application/pdf", "application/octet-stream"].map(mediaType => ({ kind: "data" as const, address: picture, mediaType })),
  ], { source: "machine" })
  const afterReturn = await returned.promise
  for (const mediaType of ["image/jpeg", "audio/wav", "video/mp4", "application/pdf", "application/octet-stream"]) {
    assert.ok(afterReturn.messages.some(message => message.content.some(part => part.kind === "text" && part.text.includes(mediaType))))
  }
  for (const context of [setup, ...session.generations]) {
    assert.ok(Buffer.byteLength(JSON.stringify(context)) < 65_536)
    assert.ok(context.messages.every(message => message.content.every(part => part.kind === "text" || part.mediaType === "application/json" || part.mediaType.startsWith("text/"))))
  }
  assert.deepEqual(f.memory.get(picture)!.data(), jpeg, "the original file remains available to tasks and clients")
  assert.ok(f.world.compile(sessid).messages.some(message => message.content.some(part => part.kind === "data" && part.mediaType === "image/jpeg")), "the provider projection never mutates the graph's compiled window")
  assert.equal(session.closed, 0)
  const next = deferred<Context>()
  session.respond = async context => { next.resolve(context); return parked }
  await session.options.onInput("Are you still there?")
  await next.promise
  assert.equal(session.closed, 0, "speech continues on the same session after the files and load")
  await call.close()
})

test("call uses an independent sessid, addressed speech and no polling; hangup preserves the chat", { timeout: 5000 }, async () => {
  let session!: TestLiveSession
  const f = (await fixture({ openLive: async (_name, options) => session = new TestLiveSession(options) }))
  try {
    await f.world.resume() // A phone button can start after the last chat answer.
    const sessid = f.machine.registers.sessid
    const events: LiveEvent[] = []
    const call = (await f.calls.start({ model: "test", onEvent: event => events.push(event) }))
    assert.deepEqual(await call.ready, { input: 16_000, output: 24_000 })
    await tick()
    const origin = f.world.trace().events.find(entry => entry.event.kind === "origin" && entry.event.parent !== undefined)!
    assert.equal(call.sessid, `sha256:${origin.address}`)
    assert.ok(!f.world.execution(origin.address)!.registers.sessid.equals(sessid))
    assert.equal(f.world.working(), false, "the microphone cannot mark the chat as working")
    assert.equal(session.turns, 1)
    await tick()
    assert.equal(session.turns, 1, "yield cannot poll the provider")
    const address = await session.options.onInput("Hello from the microphone")
    await tick()
    assert.equal(session.turns, 2)
    const input = f.world.trace().events.find(entry => entry.event.kind === "input")!
    assert.equal(input.event.kind, "input")
    if (input.event.kind !== "input") throw new Error("missing input")
    assert.equal(address, `sha256:${input.address}`)
    assert.notEqual(address, `sha256:${input.event.contentAddress}`)
    assert.ok(session.generations[1]!.messages.some(message => message.event === address))
    const repeated = await session.options.onInput("Hello from the microphone")
    assert.notEqual(repeated, address)
    await tick()
    const copies = session.generations[2]!.messages.filter(message => message.role === "user" && message.content.some(part => part.kind === "text" && part.text === "Hello from the microphone"))
    assert.equal(copies.length, 2)
    assert.equal(copies[0]!.address, copies[1]!.address)
    assert.notEqual(copies[0]!.event, copies[1]!.event)
    const run = f.world.resume()
    assert.equal(await call.close(), true)
    await run
    assert.equal(session.closed, 1)
    assert.equal(events.filter(event => event.kind === "end").length, 1)
    await assert.rejects(async () => session.options.onInput("Late speech"), /closed/)
    assert.throws(() => call.input(new Uint8Array(2), "microphone"), /closed/)
    assert.equal(f.world.status, "terminal")
    assert.equal(f.machine.registers.sessid.toString(), sessid.toString())
    assert.equal(readEvent(f.memory, f.world.execution(origin.address)!.registers.head).kind, "return")
  } finally { await f.world.shutdown() }
})

test("hangup during SDK setup closes a late handle and fences late microphone input", { timeout: 5000 }, async () => {
  const opening = deferred<LiveSession>()
  const entered = deferred<LiveOptions>()
  const f = (await fixture({ openLive: async (_name, options) => { entered.resolve(options); return opening.promise } }))
  try {
    const call = (await f.calls.start({ model: "test", onEvent: () => undefined }))
    const options = await entered.promise
    const closing = call.close()
    await assert.rejects(call.ready, /closed/)
    assert.ok(options.signal!.aborted)
    await assert.rejects(async () => options.onInput("Late"), /closed/)
    const session = new TestLiveSession(options)
    opening.resolve(session)
    await closing
    await f.world.resume()
    assert.equal(session.closed, 1)
    assert.equal(f.world.failure, undefined)
  } finally { await f.world.shutdown() }
})

test("provider end closes only the call while work delegated to the parent continues", { timeout: 5000 }, async () => {
  let session!: TestLiveSession
  const working = deferred<void>()
  const completed = deferred<Generation>()
  let parentSignal: AbortSignal | undefined
  const f = (await fixture({ openLive: async (_name, options) => session = new TestLiveSession(options) }, {
    generate: async (context, signal) => {
      if (context.messages.some(message => message.role === "user" && "source" in message && message.source === "machine" && message.content.some(part => part.kind === "text" && part.text.includes("Message from another")))) {
        parentSignal = signal
        working.resolve()
        return completed.promise
      }
      return ScriptedModel.say("Parent ready")
    },
  }))
  try {
    const events: LiveEvent[] = []
    const call = (await f.calls.start({ model: "test", onEvent: event => events.push(event) }))
    await call.ready
    await tick()
    session.respond = async () => session.turns === 2 ? ScriptedModel.call("send", { to: "caller", value: "Do the long analysis and reply when done" }) : parked
    await session.options.onInput("Please analyze it")
    await working.promise
    await tick()
    const running = f.world.resume()
    session.options.onEvent({ kind: "end", error: new LiveFault("gemini_ws_1011", { cause: new Error("private SDK details") }) })
    await call.close()
    const stopped = f.world.trace().events.map(entry => entry.event).findLast(event => event.kind === "control" && event.path?.length === 0)
    assert.ok(stopped?.kind === "control", "the live exchange enters its declared continuation")
    const output = readEvent(f.memory, stopped.at)
    assert.ok(output.kind === "output")
    const content = output.items
    assert.equal(content[0]?.kind, "data")
    if (content[0]?.kind === "data") {
      const result = JSON.parse(new TextDecoder().decode(f.memory.get(content[0].address)!.data()))
      assert.equal(result.code, "gemini_ws_1011")
      assert.equal(result.reason, "provider_ended")
      assert.equal(result.status, "ended")
      assert.equal(result.transcript, undefined, "closing media does not assemble a second history")
    }
    assert.equal(parentSignal?.aborted, false)
    completed.resolve(ScriptedModel.say("Analysis complete"))
    await running
    assert.equal(f.world.failure, undefined)
    assert.equal(events.filter(event => event.kind === "end").length, 1)
    assert.equal(session.closed, 1)
  } finally { completed.resolve(ScriptedModel.say("Analysis complete")); await f.world.shutdown() }
})

test("unavailable live authority and concurrent launch are refused without new graph state", { timeout: 5000 }, async () => {
  const unavailable = (await fixture())
  const head = unavailable.world.head
  await assert.rejects(async () => (await unavailable.calls.start({ model: "test", onEvent: () => undefined })), /unavailable/)
  assert.ok(unavailable.world.head.equals(head))
  await unavailable.world.shutdown()
  const f = (await fixture({ openLive: async (_name, options) => new TestLiveSession(options) }))
  try {
    const call = (await f.calls.start({ model: "test", onEvent: () => undefined }))
    await call.ready
    const selected = f.world.sessions().map(session => session.sessid.toString())
    await assert.rejects(async () => (await f.calls.start({ model: "test", onEvent: () => undefined })), /already active/)
    assert.deepEqual(f.world.sessions().map(session => session.sessid.toString()), selected, "a rejected launch adds no session while admitted work may advance")
    await call.close()
    await f.world.resume()
  } finally { await f.world.shutdown() }
})

test("an interrupted call cannot redial from its saved graph", { timeout: 5000 }, async () => {
  let opens = 0
  let session!: TestLiveSession
  const f = (await fixture({ openLive: async (_name, options) => { opens++; return session = new TestLiveSession(options) } }))
  try {
    const call = (await f.calls.start({ model: "test", onEvent: () => undefined }))
    await call.ready
    await tick()
    await f.registry.retain()
    await f.world.shutdown()
    // An abrupt world stop is not a hangup: only the call owner releases the media session.
    assert.equal(session.closed, 0)
    session.close()
    // New process: same durable graph, no surviving resource owner.
    const restored: Machine = new Machine({ memory: f.memory, heads: f.heads, resultBytes: 16_000,
      tools: [new MessageTool(() => { throw new Error("no pending send") })],
      model: (target, registers) => recovery.select(target, registers) ?? { generate: async () => ScriptedModel.say("Recovered") },
    })
    await restored.start()
    const world = new World(restored, { maxSteps: 10 })
    const newSystem = f.memory.append(new TextEncoder().encode("Updated voice instructions"), [])
    const updatedVoice = f.memory.append(contextDescriptorData({ name: "voice", description: "updated", parameters: { type: "object" } }, 0), [newSystem])
    assert.ok(!updatedVoice.equals(f.voice))
    const assistant = new AssistantSessions(f.memory, () => world, { chat: f.root, voice: updatedVoice, summaries: [] })
    const recovery = new VoiceCalls(f.memory, world, updatedVoice, { openLive: async () => { throw new Error("must not redial") } }, target => assistant.isCallRoutine(target))
    try {
      await recovery.recover()
      const sessid = world.trace().events.find(entry => entry.event.kind === "origin" && entry.event.parent !== undefined)!.address
      assert.equal(world.execution(sessid)?.status, "ready", "the lost exchange has ended; its declared continuation remains")
      assert.equal(world.busy, false, "recovery must not start paid parent inference")
      await world.resume()
      assert.equal(world.execution(sessid)?.status, "terminal")
      await assert.rejects(async () => (await world.acceptTo(sessid, [{ kind: "text", text: "Late speech" }])), /closed/)
      assert.equal(opens, 1)
      assert.equal(world.status, "terminal")
      assert.equal(world.failure, undefined)
      // A model-authored reuse of the old descriptor must not fall through to
      // request inference just because it no longer has a host-authored request.
      const stale = recovery.select(f.voice, restored.registers)
      assert.ok(stale)
      const controller = new AbortController()
      const waiting = stale.generate({ request: "stale", system: "", tools: [], messages: [], addresses: [] }, controller.signal)
      controller.abort(new Error("no attached client"))
      await assert.rejects(waiting, /no attached client/)
    } finally { await world.shutdown() }
  } finally { await f.world.shutdown() }
})

test("setup failures and throwing media sinks retire the resource and return the call", { timeout: 5000 }, async () => {
  for (const failure of ["setup", "sink"] as const) {
    let session!: TestLiveSession
    const f = (await fixture({ openLive: async (_name, options) => {
      if (failure === "setup") throw new Error("SDK connection refused")
      return session = new TestLiveSession(options)
    } }))
    try {
      const call = (await f.calls.start({ model: "test", onEvent: () => { throw new Error("media transport closed") } }))
      const run = f.world.resume()
      if (failure === "setup") await assert.rejects(call.ready, /SDK connection refused/)
      else {
        await call.ready
        session.options.onEvent({ kind: "audio", item: "one", data: new Uint8Array(2) })
      }
      await run
      assert.equal(f.world.status, "terminal")
      assert.equal(f.world.failure, undefined)
      if (failure === "sink") assert.equal(session.closed, 1)
      const returned = readEvent(f.memory, f.world.execution(parseReference(call.sessid, "call"))!.registers.head)
      assert.equal(returned.kind, "return")
      assert.equal(f.world.sessions().filter(process => process.status !== "terminal").length, 0)
    } finally { await f.world.shutdown() }
  }
})

test("an independent call can start during a chat decision without replacing its snapshot", { timeout: 5000 }, async () => {
  const entered = deferred<void>()
  const answer = deferred<Generation>()
  let opens = 0
  const f = (await fixture({ openLive: async (_name, options) => { opens++; return new TestLiveSession(options) } }, {
    generate: async () => { entered.resolve(); return answer.promise },
  }))
  try {
    const running = f.world.resume()
    await entered.promise
    const call = (await f.calls.start({ model: "test", onEvent: () => undefined }))
    await call.ready
    assert.equal(opens, 1)
    answer.resolve(ScriptedModel.say("Done"))
    await tick()
    assert.equal(f.world.status, "terminal")
    assert.equal(f.world.busy, true)
    await call.close()
    await running
  } finally { answer.resolve(ScriptedModel.say("Done")); await f.world.shutdown() }
})

test("composition shutdown before the first voice admission releases the call", { timeout: 5000 }, async () => {
  const f = (await fixture({ openLive: async (_name, options) => new TestLiveSession(options) }))
  let ended = 0
  const call = (await f.calls.start({ model: "test", onEvent: event => { if (event.kind === "end") ended++ } }))
  await f.calls.shutdown()
  await f.world.shutdown()
  await assert.rejects(call.ready, /closed/)
  assert.equal(ended, 1)
})

test("call duration includes setup and closes a parked session without polling", { timeout: 5000 }, async () => {
  let session!: TestLiveSession
  const f = (await fixture({ openLive: async (_name, options) => session = new TestLiveSession(options) }))
  try {
    const head = f.world.head
    await assert.rejects(async () => (await f.calls.start({ model: "test", maxDurationMs: 0, onEvent: () => undefined })), /duration/)
    assert.ok(f.world.head.equals(head))
    const ended = deferred<void>()
    const call = (await f.calls.start({ model: "test", maxDurationMs: 50, onEvent: event => { if (event.kind === "end") ended.resolve() } }))
    const run = f.world.resume()
    await call.ready
    await ended.promise
    const first = call.close()
    assert.equal(call.close(), first)
    await first
    await run
    assert.equal(session.turns, 1)
    assert.equal(session.closed, 1)
  } finally { await f.world.shutdown() }
})

const catalog = ModelCatalog.fromText(`providers:
  test: { protocol: openai, auth_env: UNUSED }
models:
  text: { provider: test, wire: text, max_output: 128, context: 32768 }
  voice:
    provider: test
    wire: voice
    max_output: 128
    context: 4096
    class: live
    modalities: { input: [text, audio], output: [text, audio] }
`)

for (const remote of [false, true]) test(`public composition binds calls with ${remote ? "hosted" : "local"} computer resources`, { timeout: 10_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-call-"))
  let session!: TestLiveSession
  const environment = { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "text", BERRY_COMPUTER_UNSAFE: "1", LOG: "off", SystemRoot: process.env["SystemRoot"] ?? process.env["SYSTEMROOT"] }
  mkdirSync(environment.BERRY_WORKSPACE)
  const runtime = new Composition({ environment, catalog, models: {
    create: () => ({ generate: async () => ScriptedModel.say("Parent ready") }),
    openLive: async (name, options) => { assert.equal(name, "voice"); return session = new TestLiveSession(options) },
  }, ...(remote ? {
    files: new FileSystem({ root: environment.BERRY_WORKSPACE }),
    computer: { spawn: async () => { throw new Error("unused remote process adapter") }, reset: async () => undefined },
  } : {}) })
  await runtime.ready
  try {
    assert.deepEqual(runtime.modelNames, ["text"])
    assert.deepEqual(runtime.liveModelNames, ["voice"])
    const head = runtime.world.head
    assert.ok(runtime.world.compile().tools.some(tool => tool.name === "send"), "the shell offers send before any descriptor is loaded")
    await assert.rejects(async () => (await runtime.startCall({ model: "text", onEvent: () => undefined })), /unavailable/)
    assert.ok(runtime.world.head.equals(head))
    const call = (await runtime.startCall({ model: "voice", onEvent: () => undefined }))
    try { await call.ready } catch (error) {
      for (const { event } of runtime.world.trace().events) if (event.kind === "return") {
        for (const part of decodeContent(runtime.world.read(event.value)!)) if (part.kind === "data") t.diagnostic(new TextDecoder().decode(runtime.world.read(part.address)!.data()))
      }
      throw error
    }
    await tick()
    assert.ok(session.generations[0]!.system.includes("voice in a live conversation"))
    assert.ok(session.generations[0]!.tools.some(tool => tool.name === "send"))
    const heard = deferred<void>()
    const respond = session.respond
    session.respond = async context => {
      if (context.messages.some(message => message.role === "user" && message.content.some(part => part.kind === "text" && part.text === "Hello"))) heard.resolve()
      return respond(context)
    }
    await session.options.onInput("Hello")
    await heard.promise
    const windows = runtime.world.trace().events.filter(entry => entry.event.kind === "observation").map(({ event }) => {
      if (event.kind !== "observation") throw new Error("not an observation")
      return JSON.parse(new TextDecoder().decode(runtime.world.read(event.value)!.data())).context.contextTokens
    })
    assert.ok(windows.includes(4096), "voice pressure uses the voice catalog window, not the parent's 32768 tokens")
    const generation = runtime.generation
    await runtime.reset()
    assert.notEqual(runtime.generation, generation)
    assert.equal(session.closed, 1)
    assert.throws(() => call.input(new Uint8Array(2), "microphone"), /closed/)
    assert.equal(runtime.world.trace().events.filter(entry => entry.event.kind === "frame").length, 0)
  } finally { await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) }
})

test("managed composition cannot bypass its supplied factory using local provider keys", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-no-live-"))
  const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_MODEL: "text", BERRY_COMPUTER_UNSAFE: "1", UNUSED: "test-only-not-a-real-key", LOG: "off", SystemRoot: process.env["SystemRoot"] ?? process.env["SYSTEMROOT"] },
    catalog, models: { create: () => ({ generate: async () => ScriptedModel.say("Done") }) },
  })
  await runtime.ready
  try {
    assert.deepEqual(runtime.liveModelNames, [])
    const head = runtime.world.head
    await assert.rejects(async () => (await runtime.startCall({ model: "voice", onEvent: () => undefined })), /unavailable/)
    assert.ok(runtime.world.head.equals(head))
  } finally { await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) }
})
