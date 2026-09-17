import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { Timers } from "../world/timers.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { Summaries, clipTranscript, spokenLine, unheardLine } from "../composition/summaries.ts"
import { Conversation } from "../server/conversation.ts"
import { noticeBody } from "../server/notices.ts"

const NOW = Date.parse("2026-09-17T12:00:00Z")
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = [], skills: readonly Address[] = []) => {
  const system = memory.append(Buffer.from(name), skills)
  const edges = edgeSet([system, ...tools, ...skills])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const until = async (condition: () => boolean) => {
  for (let n = 0; n < 1000; n++) { if (condition()) return; await tick() }
  throw new Error("condition timed out")
}

const words = (context: Context) => context.messages.flatMap(message => message.content.flatMap(part => part.kind === "text" ? [part.text] : [])).join("\n")

test("a summary is the host's own routine: launched on its own line with the transcript in its argument, its words delivered to the feed as Berry's, the root never woken", async t => {
  const memory = volatileMemory(), heads = new VolatileHead()
  let world!: World, now = NOW
  const callbacks = new Set<() => void>()
  const timers = new Timers(memory, () => world, { now: () => now, later: callback => { callbacks.add(callback); return () => { callbacks.delete(callback) } }, fault: () => {} }, { entries: 128, valueBytes: 65536 })
  const recordingSummary = descriptor(memory, "recording-summary")
  const callSummary = descriptor(memory, "call-summary")
  // recording-summary stands among the root's tools; call-summary behind a skill the root's text names.
  const skill = descriptor(memory, "perception-work", [callSummary])
  const root = descriptor(memory, "root", [appendValue(memory, timers.definition), recordingSummary], [skill])
  const turns: Readonly<{ name: string; context: Context }>[] = []
  const machine = new Machine({ memory, heads, resultBytes: 16000, tools: [timers], model: target => ({ generate: async context => {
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
  // The root has answered its argument and returned, the way it stands between a person's messages.
  await world.resume()
  const summaries = new Summaries(memory, () => world, timers, () => root, () => new Date(now).toISOString())
  t.after(() => summaries.stop())
  assert.equal(summaries.routine("recording-summary")?.toString(), recordingSummary.toString())
  assert.equal(summaries.routine("call-summary")?.toString(), callSummary.toString(), "a routine behind a named skill is found too")
  assert.equal(summaries.routine("root"), undefined, "the root is no routine of itself")
  assert.equal(summaries.routine("absent"), undefined)
  assert.equal(summaries.owns(recordingSummary), true)
  assert.equal(summaries.owns(callSummary), true)
  assert.equal(summaries.owns(root), false, "the root is nobody's routine")
  summaries.start()
  await until(() => !world.busy)
  const rootTurns = turns.filter(turn => turn.name === "root").length
  const source = appendValue(memory, { status: "closed", count: 2 })
  const session = reference(appendValue(memory, { call: "fixture" }))
  const transcript = ["0:00 you: Let us fix the roof first", "0:07 someone: The quote comes on Monday"]
  await summaries.of("recording-summary")({ source, link: `recording:${reference(source)}`, transcript, began: "2026-09-17T11:50:00.000Z", named: { session } })
  const pending = timers.pending()
  assert.equal(pending.length, 1)
  assert.equal(pending[0]!.at, new Date(now).toISOString())
  timers.start()
  for (const callback of [...callbacks]) callback()
  await until(() => turns.some(turn => turn.name === "recording-summary"))
  const frame = turns.find(turn => turn.name === "recording-summary")!
  const named = JSON.parse(frame.context.argument!.text) as { source: string; link: string; session: string; began: string; transcript: string[]; unread?: string }
  assert.ok(reference(source).startsWith(named.source) && named.source.length >= 19, "the routine names the fixed source the host gave, in the window's own spelling")
  assert.deepEqual(named.transcript, transcript, "the transcript stands in the argument: nothing to load")
  assert.ok(named.link.startsWith("recording:sha256:") && `recording:${reference(source)}`.startsWith(named.link), "the link target stands ready to copy, never an address for the routine to compose")
  assert.equal(named.began, "2026-09-17T11:50:00.000Z")
  assert.equal(named.unread, undefined)
  assert.ok(named.session.length >= 19, "what else the owner named rides along")
  // The routine's words reach the feed as Berry's own message, a notice carries them, and the root never generated.
  const delivered = () => new Conversation(world).page(world.head).messages.filter(message => message.role === "assistant" && message.origin?.via === "host:summaries")
  await until(() => delivered().length === 1)
  const [message] = delivered()
  assert.deepEqual(message!.content, [{ kind: "text", text: `Summary of ${transcript.join(" | ")}` }])
  assert.match(noticeBody(message!) ?? "", /^Summary of/)
  await until(() => !world.busy)
  assert.equal(turns.filter(turn => turn.name === "root").length, rootTurns, "the root line was never occupied: no invocation on it, no generation of it")
  assert.ok(!turns.some(turn => /Machine initiated these invocations/.test(words(turn.context))))
  assert.equal(timers.pending().length, 0)
  await summaries.deliver()
  assert.equal(delivered().length, 1, "a delivery is made once")
  const sessions = world.sessions().slice(1)
  assert.equal(sessions.length, 1, "the routine ran as a session of its own")
  assert.equal(sessions[0]!.status, "terminal")
  const window = world.compile()
  assert.ok(window.messages.some(entry => entry.role === "user" && "source" in entry && entry.source === "machine"
    && entry.content.some(part => part.kind === "data" && Buffer.from(part.data).toString("utf8").includes("Summary of"))), "the root reads the delivered summary as the machine's evidence, and nothing woke it")
  const none = new Summaries(memory, () => world, timers, () => undefined, () => new Date(now).toISOString())
  await none.of("call-summary")({ source, link: `session:${session}`, transcript: [] })
  assert.equal(timers.pending().length, 0, "without a root there is no routine and no obligation")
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
