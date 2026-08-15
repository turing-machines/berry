import { test } from "node:test"
import assert from "node:assert/strict"
import { Block, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import { headNameFrom, processIdFor, toolNameFrom } from "../../core/names.ts"
import { StoreModel } from "../../core/store-model.ts"
import { Head } from "../../machine/head.ts"

/** §5.7 with §11.13: a process record's anchor is the admitted block
 * its ProcessId decodes to — the launching `tool_call`, or the
 * `revived` process record a revival chain derives its successor
 * from. A boot once died refusing its own machine's second-generation
 * revival; the chain admits now, and a non-revival process anchor
 * still refuses. */

const machine = { kind: "machine", data: null }
const head = headNameFrom("main")

const rig = () => {
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "root" }] }, provenance: machine, parents: [] })
  const call = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: toolNameFrom("sys_spawn"), input: { args: [] }, targets: { block: root.id } },
    provenance: { kind: "model", data: null },
    parents: [root.id],
  })
  const revival = Block.create({
    type: PROCESS_TYPE,
    payload: { process: processIdFor(head, call.id), event: "revived", program: root.id, args: [] },
    provenance: machine,
    // §4.7: the program pin is a parent — a revival's closure carries
    // its program locally, exactly as recovery mints it.
    parents: [call.id, root.id],
  })
  const model = StoreModel.empty().apply({ blocks: [root, call, revival], headChanges: [Head.create(head, root.id)] }, new Map())
  return { root, call, revival, model }
}

test("§11.13: a second-generation revival anchors at the prior revival record and ADMITS", () => {
  const { root, revival, model } = rig()
  // The successor derives its program from the prior revival's own pin
  // (recovery.ts) — same program, new anchor, both as parents.
  const second = Block.create({
    type: PROCESS_TYPE,
    payload: { process: processIdFor(head, revival.id), event: "revived", program: root.id, args: [] },
    provenance: machine,
    parents: [revival.id, root.id],
  })
  const next = model.apply({ blocks: [second], headChanges: [] }, new Map())
  assert.ok(next.block(second.id) !== undefined)
  // and the successor's own units admit against the revival anchor too
  const unit = Block.create({
    type: PROCESS_TYPE,
    payload: { process: processIdFor(head, revival.id), event: "stdout", part: { kind: "text", text: "serving" } },
    provenance: { kind: "process", data: null },
    parents: [revival.id],
  })
  assert.ok(next.apply({ blocks: [unit], headChanges: [] }, new Map()).block(unit.id) !== undefined)
})

test("§5.7: a process anchored at a NON-revival process record still refuses — the chain admits only its own links", () => {
  const { call, model } = rig()
  const exit = Block.create({
    type: PROCESS_TYPE,
    payload: { process: processIdFor(head, call.id), event: "exit", code: 0, signal: null },
    provenance: machine,
    parents: [call.id],
  })
  const withExit = model.apply({ blocks: [exit], headChanges: [] }, new Map())
  const stray = Block.create({
    type: PROCESS_TYPE,
    payload: { process: processIdFor(head, exit.id), event: "stdout", part: { kind: "text", text: "ghost" } },
    provenance: { kind: "process", data: null },
    parents: [exit.id],
  })
  assert.throws(
    () => withExit.apply({ blocks: [stray], headChanges: [] }, new Map()),
    (error: unknown) => (error as { fault?: { code?: string } }).fault?.code === "process_call_invalid",
  )
})
