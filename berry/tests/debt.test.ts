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
