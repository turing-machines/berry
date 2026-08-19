import { test } from "node:test"
import assert from "node:assert/strict"
import type { Completion, HeadId } from "../tape/block.ts"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { deliverTermination, sweepDebts } from "../world/debt.ts"

/**
 * The debt program (§6): closure delivery over the tape — the Wheeler
 * address read from the graph, exactly-once by content, healing sweeps.
 */

const main = "main" as HeadId
const worker = "worker" as HeadId

const closeWithAnswer = (text: string): Completion => ({
  stop: "trap",
  content: [{ kind: "text", text }],
  call: { tool: "close", args: {} },
})

const rig = (reel: readonly Completion[]) => {
  const tape = new MemoryTape()
  const machine = new Machine(tape, new ScriptedModel(reel))
  const port = new Port(machine)
  return { tape, machine, port }
}

test("a terminated child's answer closure returns to its parent — the Wheeler address read from the graph", async () => {
  const { tape, machine, port } = rig([
    trap("boot", { name: "worker", input: "task: answer 42" }),
    say("dispatched"),
    closeWithAnswer("the answer is 42"), // the worker answers IN its close trap and terminates
    say("got the return"), // the delivery re-activates main; this consumes it
  ])
  port.boot(main, "go")
  await machine.settle()
  // wire the debt program the way the composition does, then sweep
  sweepDebts(machine, port)
  await machine.settle()

  assert.equal(machine.headOf(worker)?.status, "closed")
  const read = machine.read
  let delivery
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block?.head === main && block.body.kind === "input" && block.provenance === "process") delivery = block
  }
  assert.ok(delivery !== undefined, "the return landed as a process input on the parent")
  const json = delivery.body.kind === "input" ? delivery.body.content.find((held) => held.kind === "json") : undefined
  assert.ok(json !== undefined && json.kind === "json")
  const value = json.value as { returned: string; final: string }
  assert.equal(value.returned, "worker")
  const final = read(value.final as never)
  assert.ok(final !== undefined && final.body.kind === "output")
  assert.match(JSON.stringify(final.body.completion.content), /the answer is 42/) // the final answer, by address
  assert.ok(delivery.parents.includes(value.final as never)) // the block part made the answer a parent: the closure rides
})

test("delivery is exactly-once by content — sweeps and restarts replay into the same address", async () => {
  const { tape, machine, port } = rig([
    trap("boot", { name: "worker", input: "task" }),
    say("dispatched"),
    closeWithAnswer("done"),
  ])
  port.boot(main, "go")
  await machine.settle()
  sweepDebts(machine, port)
  const after = [...tape.scan()].length
  sweepDebts(machine, port)
  sweepDebts(machine, port)
  assert.equal([...tape.scan()].length, after) // replay collapsed: the tape is the ledger
  // a crash between close and delivery: a fresh machine over the same tape heals it
  const revived = new Machine(tape, new ScriptedModel([]))
  sweepDebts(revived, new Port(revived))
  assert.equal([...tape.scan()].length, after)
})

test("a root head returns to nobody, and a closed parent takes no delivery", async () => {
  const { tape, machine, port } = rig([say("alone")])
  port.boot(main, "hello")
  await machine.settle()
  port.close(main)
  const before = [...tape.scan()].length
  assert.equal(deliverTermination(machine, port, main), false) // no Wheeler edge: the world reads the tape itself
  assert.equal(sweepDebts(machine, port), 0)
  assert.equal([...tape.scan()].length, before)
})

test("a child closing after its parent closed returns quietly — no throw, no forced write", async () => {
  const { tape, machine, port } = rig([
    trap("boot", { name: "worker", input: "task" }),
    say("dispatched"),
    closeWithAnswer("too late"),
  ])
  port.boot(main, "go")
  await machine.settle()
  port.close(main)
  const before = [...tape.scan()].length
  assert.equal(deliverTermination(machine, port, worker), false)
  assert.equal([...tape.scan()].length, before)
})

test("the monitor-wait — the trap waits lawfully, the callee's final IS its result, the caller resumes", async () => {
  const { tape, machine, port } = rig([
    trap("boot", { name: "worker", input: "task", wait: true }),
    closeWithAnswer("42"), // the worker answers in its close and terminates
    say("resumed with the answer"),
  ])
  port.boot(main, "go")
  await machine.settle()
  // the caller is frozen on its own trap; the worker already closed
  const frozen = machine.headOf(main)
  assert.ok(frozen !== undefined)
  const trapBlock = machine.read(frozen.tip)
  assert.ok(trapBlock !== undefined && trapBlock.body.kind === "output" && trapBlock.body.completion.stop === "trap")
  assert.equal(machine.owes(frozen), false) // the edge is frozen: it owes nothing IT can act on
  assert.equal(machine.headOf("worker" as HeadId)?.status, "closed")

  sweepDebts(machine, port)
  await machine.settle()
  const after = [...tape.scan()].length
  // the pair: the trap's own result, from the callee, wearing process
  const state = machine.headOf(main)
  assert.ok(state !== undefined)
  const kinds: string[] = []
  let pair
  let cursor = state.tip
  for (;;) {
    const block = machine.read(cursor)
    if (block === undefined) break
    kinds.push(block.body.kind)
    if (block.body.kind === "result") pair = block
    if (block.body.kind === "boot") break
    const next = block.parents[0]
    if (next === undefined) break
    cursor = next
  }
  assert.deepEqual(kinds.reverse(), ["boot", "output", "result", "output"]) // trap → its deferred pair → resumption
  assert.ok(pair !== undefined && pair.body.kind === "result")
  assert.equal(pair.body.call, trapBlock.id) // the callee's final answered THE CALL itself
  assert.equal(pair.provenance, "process")
  assert.ok(pair.parents[0] === trapBlock.id) // chain discipline holds through the deferred pair
  // exactly-once: replay collapses
  sweepDebts(machine, port)
  sweepDebts(machine, port)
  assert.equal([...tape.scan()].length, after)
})

test("inputs during a wait queue and keep — the frozen edge takes them only after the pair", async () => {
  const { machine, port } = rig([
    trap("boot", { name: "worker", input: "task", wait: true }),
    closeWithAnswer("done"),
    say("resumed, consuming the meanwhile"),
  ])
  port.boot(main, "go")
  await machine.settle()
  port.deliver(main, "meanwhile")
  const frozen = machine.headOf(main)
  assert.ok(frozen !== undefined)
  assert.equal(frozen.inputQueue.length, 1)
  assert.equal(machine.owes(frozen), false) // queued, but the edge stays frozen
  await machine.settle() // a no-op for the frozen head
  sweepDebts(machine, port)
  await machine.settle()
  const state = machine.headOf(main)
  assert.ok(state !== undefined)
  assert.equal(state.inputQueue.length, 0) // the resumption drew the meanwhile in
  const tip = machine.read(state.tip)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "halt")
})

test("recovery tells a waiting call from a crash by the graph alone — no false terminal, the pair still arrives", async () => {
  const tape = new MemoryTape()
  {
    const machine = new Machine(tape, new ScriptedModel([trap("boot", { name: "worker", input: "task", wait: true })]))
    const port = new Port(machine)
    port.boot(main, "go")
    await machine.settle() // main freezes; the worker idles open (empty reel halts it)
  }
  const revived = new Machine(tape, new ScriptedModel([closeWithAnswer("late answer"), say("resumed after restart")]))
  const port = new Port(revived)
  // recovery did NOT terminalize the waiting trap
  for (const hash of tape.scan()) {
    const block = revived.read(hash)
    assert.ok(!JSON.stringify(block?.body ?? null).includes("machine_restarted"), "a waiting call must survive recovery")
  }
  port.deliver("worker" as HeadId, "finish now")
  await revived.settle() // the worker closes with its answer
  sweepDebts(revived, port)
  await revived.settle()
  const state = revived.headOf(main)
  assert.ok(state !== undefined)
  const tip = revived.read(state.tip)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "halt") // resumed
})
