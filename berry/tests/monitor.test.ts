import { test } from "node:test"
import assert from "node:assert/strict"
import { canonicalText } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { idOf } from "../tape/block.ts"
import { Machine } from "../machine/machine.ts"
import { TRAP_TABLE } from "../machine/instructions.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Port } from "../world/port.ts"
import { monitorSwitch, processOf } from "../world/monitor.ts"

/**
 * The monitor (§13): its first service, witnessed. A process is a register
 * image; switch saves the caller as a standing record and writes the
 * target's image — spawn starts a fresh window, restore is verbatim, the
 * mask never crosses, and the monitor's state derives from the tape.
 */

const TABLE = { ...TRAP_TABLE, switch: monitorSwitch() }

const rig = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  const machine = new Machine(tape, model, TABLE)
  const port = new Port(machine)
  return { tape, model, machine, port }
}

test("switch spawns a fresh context — the window starts at the call, the handoff is its first sight", async () => {
  // reel: root chats, then spawns; the worker answers in its own window
  const { machine: m, model: mm, port: p } = rig([
    say("hello from root"),
    trap("switch", { system: "worker-pin", input: "solve 6*7" }),
    say("42 — solved in a clean window"),
  ])
  const rp = p.place("You are the root persona.")
  const wp = p.place("You follow the research routine.")
  m.writeRegisters([
    { name: "system", block: rp },
    { name: "worker-pin", block: wp },
  ])
  p.deliver("hi")
  await m.settle()
  p.deliver("spawn the worker")
  await m.settle()
  // the registers switched: the worker's declaration rules, the window starts at the call
  const registers = m.state().registers
  assert.equal(registers.system, wp)
  assert.ok(registers.after !== undefined)
  assert.ok(registers.bindings.get("caller") !== undefined) // the way back stands in the registers, never only in prose
  // the worker's compiled context: fresh window — the handoff pair and the
  // queued input, NOTHING of the root's conversation
  const worker = mm.contexts[mm.contexts.length - 1]
  assert.ok(worker !== undefined)
  const text = canonicalText(worker as unknown as Json)
  assert.match(text, /research routine/) // the new declaration rules
  assert.match(text, /first sight/) // the handoff arrived
  assert.match(text, /solve 6\*7/) // the first activation queued
  assert.ok(!text.includes("hello from root")) // the old window is out of sight
  assert.ok(!text.includes("root persona")) // and so is the old declaration
})

test("switch restores a saved image verbatim and `returned` carries the Wheeler register", async () => {
  const declarationText = "You are the root persona."
  const { machine, model, port } = rig([
    say("hello from root"),
    trap("switch", { system: "worker-pin", input: "work" }),
    say("worker done"),
    trap("switch", { to: "caller" }), // the way back by its register name — the road the live tape demanded
    say("home again"),
  ])
  const rootPin = port.place(declarationText)
  const workerPin = port.place("You are the worker.")
  machine.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  // the saved root image is deterministic — premint its address and hand
  // it to the reel through a binding, the model's own road
  const savedRoot = idOf({
    parents: [rootPin],
    body: {
      kind: "data",
      content: [{ kind: "json", value: { process: { system: rootPin as string } } }, { kind: "block", block: rootPin }],
    },
    provenance: "machine",
  })
  machine.writeRegisters([{ name: "saved-root", block: savedRoot }])
  port.deliver("hi")
  await machine.settle()
  port.deliver("go")
  await machine.settle()
  port.deliver("come home") // the worker's terminal is knocked; it switches back
  await machine.settle()
  // after the round trip the root image is back, verbatim
  const registers = machine.state().registers
  assert.equal(registers.system, rootPin)
  assert.equal(registers.after, undefined) // root never had a cursor; the restore unbinds it
  // the process record stands on the tape and reads back as the image
  const record = machine.read(savedRoot)
  assert.ok(record !== undefined)
  assert.deepEqual(processOf(record.body), { system: rootPin })
  // the Wheeler register: `returned` names the worker's last block, and the
  // resumed root sees the whole terminal history (its window was unbounded)
  const returned = registers.bindings.get("returned")
  assert.ok(returned !== undefined)
  const home = model.contexts[model.contexts.length - 1]
  const text = canonicalText(home as unknown as Json)
  assert.match(text, /hello from root/) // its own history is back
  assert.match(text, /worker done/) // and the guest segment reads in sequence — the terminal truth
})

test("the mask never crosses a switch — attenuation is monotone through the monitor", async () => {
  const { machine, port } = rig([
    trap("bind", { name: "tools", value: ["bind", "load", "close"] }), // switch masked off
    say("narrowed"),
    trap("switch", { system: "somewhere" }),
    say("held"),
  ])
  const pin = port.place("declaration")
  machine.writeRegisters([{ name: "system", block: pin }])
  port.deliver("narrow")
  await machine.settle()
  port.deliver("try to switch")
  await machine.settle()
  const registers = machine.state().registers
  assert.equal(registers.system, pin) // the masked switch switched nothing
  assert.deepEqual(registers.tools, ["bind", "load", "close"]) // the sandbox held
})

test("the monitor's state derives from the tape — a saved process survives power-off", async () => {
  const { tape, machine, port } = rig([trap("switch", { system: "worker-pin" }), say("switched")])
  const rootPin = port.place("root declaration")
  const workerPin = port.place("worker declaration")
  machine.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await machine.settle()
  // power-off: registers die with the machine; the record does not
  const reborn = new Machine(tape, new ScriptedModel([trap("switch", { to: "saved" }), say("restored")]), TABLE)
  const rebornPort = new Port(reborn)
  const saved = idOf({
    parents: [rootPin],
    body: {
      kind: "data",
      content: [{ kind: "json", value: { process: { system: rootPin as string } } }, { kind: "block", block: rootPin }],
    },
    provenance: "machine",
  })
  assert.ok(reborn.read(saved) !== undefined) // the image outlived the power cycle
  reborn.writeRegisters([{ name: "saved", block: saved }])
  rebornPort.deliver("restore the root")
  await reborn.settle()
  assert.equal(reborn.state().registers.system, rootPin) // restored from the tape alone
})
