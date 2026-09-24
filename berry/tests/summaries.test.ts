import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue, RETURN_VIA } from "../processor/invocation.ts"
import { appendEvent, type Event } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { line } from "../processor/registers.ts"
import { callSpeakers, clipTranscript, spokenLine, unheardLine } from "../composition/transcript.ts"
import { AssistantSessions } from "../composition/assistant-sessions.ts"
import { Conversation } from "../server/conversation.ts"
import { noticeBody } from "../server/notices.ts"

const descriptor = (memory: Memory, name: string, tools: readonly Address[] = [], skills: readonly Address[] = [], session = false) => {
  const system = memory.append(Buffer.from(name), skills)
  const edges = edgeSet([system, ...tools, ...skills])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" }, ...(session ? { session: true as const } : {}) }, edges.findIndex(edge => edge.equals(system))), edges)
}
const until = async (condition: () => boolean) => {
  for (let n = 0; n < 1000; n++) { if (condition()) return; await tick() }
  throw new Error("condition timed out")
}

const words = (context: Context) => context.messages.flatMap(message => message.content.flatMap(part => part.kind === "text" ? [part.text] : [])).join("\n")

test("a summary routine's words are the person's message as they stand, and reach its initiating chat as evidence that wakes nothing", async t => {
  const memory = volatileMemory(), heads = new VolatileHead()
  let world!: World
  // The summary programs are the machine's own, roots of their own beside the chat's: the registry is handed them by name.
  const recordingSummary = descriptor(memory, "recording-summary", [], [], true)
  const voiceSummary = descriptor(memory, "voice-summary")
  const root = descriptor(memory, "root")
  const turns: Readonly<{ name: string; context: Context }>[] = []
  const machine = new Machine({ memory, heads, resultBytes: 16000, model: target => ({ generate: async context => {
    const name = readContextDescriptor(memory, target).name
    turns.push({ name, context })
    if (name === "recording-summary") {
      const argument = JSON.parse(context.argument!.text) as { transcript: string[] }
      return ScriptedModel.say(`Summary of ${argument.transcript.join(" | ")}`)
    }
    return ScriptedModel.say("Done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  world = new World(machine, { maxSteps: 20 })
  t.after(() => world.shutdown())
  const endings = new AssistantSessions(memory, () => world, { chat: root, summaries: [recordingSummary, voiceSummary] })
  assert.equal(endings.kindOfRoutine(recordingSummary), "summary")
  assert.equal(endings.kindOfRoutine(voiceSummary), "summary")
  assert.equal(endings.kindOfRoutine(root), "chat", "the root is the chat, nobody's routine")
  assert.equal(endings.hidden(recordingSummary), true, "a summary is the machine's own: no client lists it")
  assert.equal(endings.hidden(root), false)
  const source = appendValue(memory, { status: "closed", count: 2 })
  const session = reference(appendValue(memory, { call: "fixture" }))
  const transcript = ["0:00 you: Let us fix the roof first", "0:07 someone: The quote comes on Monday"]
  await world.launch(recordingSummary, appendValue(memory, { source: reference(source), transcript, began: "2026-09-17T11:50:00.000Z", session }))
  await until(() => turns.some(turn => turn.name === "recording-summary"))
  const frame = turns.find(turn => turn.name === "recording-summary")!
  const named = JSON.parse(frame.context.argument!.text) as { source: string; session: string; began: string; transcript: string[]; unread?: string }
  assert.ok(reference(source).startsWith(named.source) && named.source.length >= 19, "the routine names the fixed source the host gave, in the window's own spelling")
  assert.deepEqual(named.transcript, transcript, "the transcript stands in the argument: nothing to load")
  assert.equal(Object.hasOwn(named, "link"), false)
  assert.equal(named.began, "2026-09-17T11:50:00.000Z")
  assert.equal(named.unread, undefined)
  assert.ok(named.session.length >= 19, "what else the owner named rides along")
  // The routine's words reach the feed as Berry's own message, a notice carries them, and the root never generated:
  // the chat re-telling what a routine said to the person cost 32 of 44 endings a generation of their own (phone,
  // 2026-09-20..23).
  const said = "Summary of 0:00 you: Let us fix the roof first | 0:07 someone: The quote comes on Monday"
  const delivered = () => new Conversation(world).page(world.head).messages.filter(message => message.role === "assistant" && message.content.some(part => part.kind === "text" && part.text === said))
  await until(() => delivered().length === 1)
  const [message] = delivered()
  assert.deepEqual(message!.content, [{ kind: "text", text: said }])
  assert.equal(noticeBody(message!), said)
  assert.equal(typeof message!.address, "string", "the displayed answer is the routine's own value")
  assert.equal(message!.files, undefined)
  await until(() => !world.busy)
  assert.equal(turns.filter(turn => turn.name === "root").length, 0, "the initiating chat is not woken to say it again")
  assert.equal(delivered().length, 1, "a delivery is made once")
  const sessions = world.sessions({ ended: true }).slice(1)
  assert.equal(sessions.length, 1, "the routine ran as a session of its own")
  assert.equal(sessions[0]!.status, "terminal")
  // The person speaks: the root wakes with the delivered summary in its window as the machine's evidence.
  await world.input([{ kind: "text", text: "What was said?" }])
  await until(() => !world.busy)
  const reply = turns.find(turn => turn.name === "root")
  assert.ok(reply !== undefined, "the person's message wakes the root")
  assert.match(words(reply.context), /Machine initiated these invocations/, "the interface used an actual invocation")
  assert.ok(reply.context.messages.some(entry => entry.role === "user" && "source" in entry && entry.source === "machine" && entry.origin?.via === RETURN_VIA
    && entry.content.some(part => part.kind === "text" && part.text.includes("Summary of"))), "the root reads the delivered summary as the machine's evidence")

})

test("transcript lines are spelled one way for every media session, and a transcript that does not fit is cut where the argument says", () => {
  assert.equal(spokenLine("you", "  Let us   fix the roof\nfirst ", 65), "1:05 you: Let us fix the roof first")
  assert.equal(spokenLine("Berry", "Sure"), "Berry: Sure")
  assert.equal(spokenLine("someone", "later", 3725), "1:02:05 someone: later")
  assert.equal(unheardLine("inference_unavailable", 1, 1.875), "0:01–0:02 [not heard: inference_unavailable]")
  const lines = ["0:00 you: one", "0:05 you: two", "0:09 you: three"]
  assert.deepEqual(clipTranscript(lines), { transcript: lines })
  const cut = clipTranscript(lines, 40)
  assert.deepEqual(cut.transcript, ["0:00 you: one", "0:05 you: two"])
  assert.equal(cut.unread, "line 3 of 3, 0:09 you: three")
})

test("a call's line names an input by its own recorded fact: one that does not wake the line is heard wherever it stands, the tail with no output after it included", () => {
  const memory = volatileMemory()
  const block = appendValue(memory, {})
  // The record as a call leaves it (phone 2026-09-20): a hearing's passages are inputs with wake false, its end wakes.
  const events: readonly ((predecessor: Address) => Event)[] = [
    predecessor => ({ kind: "input", predecessor, content: [{ kind: "text", text: "The harbour pilot boards at dawn." }], origin: { via: "call" }, wake: false }),
    predecessor => ({ kind: "input", predecessor, content: [{ kind: "text", text: "When does the ferry leave?" }], origin: { via: "call" } }),
    predecessor => ({ kind: "output", predecessor, items: [{ kind: "text", text: "At nine" }] }),
    predecessor => ({ kind: "input", predecessor, content: [{ kind: "text", text: "A machine's note" }], source: "machine" }),
    predecessor => ({ kind: "input", predecessor, content: [{ kind: "text", text: "And the last one back?" }], origin: { via: "call" } }),
    predecessor => ({ kind: "output", predecessor, items: [] }),
    predecessor => ({ kind: "input", predecessor, content: [{ kind: "text", text: "Is there a later ferry" }], origin: { via: "call" } }),
    predecessor => ({ kind: "input", predecessor, content: [{ kind: "text", text: "The tide turns before noon." }], origin: { via: "call" }, wake: false }),
    predecessor => ({ kind: "input", predecessor, content: [{ kind: "text", text: "The pilot leaves the ship at the bar." }], origin: { via: "call" }, wake: false }),
  ]
  const head = events.reduce((predecessor, event) => appendEvent(memory, event(predecessor)), appendEvent(memory, { kind: "origin", target: block, argument: block }))
  const speaker = callSpeakers()
  const transcript: string[] = []
  for (const { event } of line(memory, head).slice().reverse()) {
    const who = speaker(event)
    const parts = who === undefined ? [] : event.kind === "input" ? event.content : event.kind === "output" ? event.items : []
    const text = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ")
    if (text) transcript.push(spokenLine(who === "voice" ? "Berry" : who === "heard" ? "heard" : "you", text))
  }
  assert.deepEqual(transcript.reverse(), [
    "heard: The harbour pilot boards at dawn.", "you: When does the ferry leave?", "Berry: At nine",
    "heard: And the last one back?", "you: Is there a later ferry",
    "heard: The tide turns before noon.", "heard: The pilot leaves the ship at the bar.",
  ], "a passage before an answered question is heard, not the question's; a waking input answered with nothing is heard; a waking input nothing followed stays the person's; the tail's passages are heard with no output to read them off")
})
