import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { SessionRegistry } from "../composition/sessions/registry.ts"
import { VoiceCalls } from "../composition/voice-calls.ts"
import { Machine } from "../machine.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Generation, LiveOptions, LiveSession } from "../model.ts"
import { World } from "../world/world.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"

const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(Buffer.from(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("a computation waiting for input stays waiting through the machine's own results: the compactor's summary wakes no call, the next words do", () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const processor = new Processor(memory, { resultBytes: 16_000 })
  const origin = processor.origin(root, appendValue(memory, {}))
  // The machine starts the compactor on a ready line; the line goes on beside it.
  const invoked = processor.invoke(origin, compact, appendValue(memory, {}))
  assert.equal(processor.state(invoked).status, "ready")
  // A routine's invocation forks a frame and selects it: the request is the output the selection follows.
  const selection = readEvent(memory, invoked)
  const request = selection.kind === "selection" ? selection.predecessor : invoked
  // The line answers and waits for the next words.
  const waiting = processor.step(processor.state(invoked), { items: [{ kind: "text", text: "Yes, I hear you" }], finishReason: "yield" })
  assert.equal(processor.state(waiting).status, "waiting")
  assert.equal(processor.state(waiting).awaitingInput, true)
  // The compactor's summary returns: the machine's own result, no reason to step (desktop 2026-09-17: a call apologized for nothing).
  const settled = processor.result(waiting, request, 0, appendValue(memory, { summary: "the first exchange" }))
  assert.equal(processor.state(settled).awaitingInput, true, "the machine's own result wakes no waiting computation")
  assert.equal(processor.state(settled).status, "waiting")
  // The person's words do.
  const woken = processor.input(settled, [{ kind: "text", text: "Hello" }], {})
  assert.equal(processor.state(woken).status, "ready")
  // The model's own call returning is the model's reason to step, as before.
  const asked = processor.step(processor.state(woken), { items: [{ kind: "call", tool: "compact", arguments: {} }], finishReason: "tool" })
  const forked = readEvent(memory, asked)
  const answered = processor.result(asked, forked.kind === "selection" ? forked.predecessor : asked, 0, appendValue(memory, { ok: true }))
  assert.equal(processor.state(answered).status, "ready")
})

// The machine's input clock set far under the test's length, so a wait it bounds ends inside the test.
const INPUT_BOUND_MS = 40

const callFixture = async (held: boolean) => {
  const memory = volatileMemory()
  const voice = descriptor(memory, "voice"), root = descriptor(memory, "root")
  const lives: Array<{ options: LiveOptions; session: LiveSession; closed: number }> = []
  let calls!: VoiceCalls
  let registry!: SessionRegistry
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16_000, inputTimeoutMs: INPUT_BOUND_MS,
    ...(held ? { held: registers => registry.held(registers) } : {}),
    model: (target, registers) => calls.select(target, registers) ?? { generate: async (): Promise<Generation> => ({ items: [{ kind: "text", text: "Chat" }], finishReason: "stop" }) } })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  calls = new VoiceCalls(memory, world, voice, { openLive: async (_name, options) => {
    const session: LiveSession = { rate: { input: 16_000, output: 24_000 }, input() {}, close() { live.closed++; options.onEvent({ kind: "end" }) }, generate: async () => ({ items: [], finishReason: "yield" }) }
    const live = { options, session, closed: 0 }
    lives.push(live)
    return session
  } })
  registry = new SessionRegistry(memory, () => world, { chat: "root", voice: "voice", summaries: {} })
  return { world, calls, lives }
}

test("a call's wait for words has no clock: a call that only listens past the input bound still waits, and its media session's closing ends it", { timeout: 5000 }, async () => {
  // Phone 2026-09-19T22:05:36Z to 22:10:36Z: a call heard only passages (wake: false) for 300 s, the machine ended it
  // with "computation input wait expired" and hung up on the person, a task's ending unspoken.
  const f = await callFixture(true)
  try {
    const call = await f.calls.start({ model: "test", onEvent: () => {} })
    await call.ready
    for (let n = 0; n < 4; n++) {
      await sleep(INPUT_BOUND_MS)
      await f.lives[0]!.options.onInput(`The room goes on talking, part ${n}.`, { passage: true })
    }
    assert.equal(f.world.execution(call.identity)!.status, "waiting", "four input bounds of listening and the call still waits")
    assert.equal(f.lives[0]!.closed, 0, "the machine has not hung up")
    // The call's own liveness: the media session closing, the provider's end or the socket's, ends the line.
    f.lives[0]!.session.close()
    await sleep(20)
    assert.equal(f.world.execution(call.identity)!.status, "terminal")
  } finally { await f.world.shutdown() }
})

test("an ordinary line's wait keeps its clock: the same line not held is ended at the input bound", { timeout: 5000 }, async () => {
  const f = await callFixture(false)
  try {
    const call = await f.calls.start({ model: "test", onEvent: () => {} })
    await call.ready
    await sleep(INPUT_BOUND_MS * 4)
    assert.equal(f.world.execution(call.identity)!.status, "terminal")
    assert.equal(f.lives[0]!.closed, 1)
  } finally { await f.world.shutdown() }
})
