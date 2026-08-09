import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, toolNameFrom } from "../../core/names.ts"
import { StoreModel } from "../../core/store-model.ts"
import { StepView } from "../../machine/step-view.ts"
import { Head } from "../../machine/head.ts"
import { admitSystoolCall } from "../../machine/admission.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const sys = (name: string) => toolNameFrom(name)

const rig = () => {
  const root = msg({ role: "user", parts: [{ kind: "text", text: "root" }] })
  const model = StoreModel.empty().apply(
    { blocks: [root], applyRefs: [], headChanges: [Head.create(headNameFrom("main"), root.id)] },
    new Map(),
  )
  const view = new StepView(model)
  const assistant = msg({ role: "assistant", parts: [{ kind: "text", text: "made" }] }, [root.id])
  view.addBlock(assistant)
  return { root, model, view, assistant }
}

const admitted = (call: ReturnType<typeof admitSystoolCall>) => {
  assert.ok(call.targets !== null, `expected admission, got ${call.targets === null ? call.fault.code : ""}`)
  return call
}

const refused = (call: ReturnType<typeof admitSystoolCall>) => {
  assert.equal(call.targets, null)
  return call as Extract<ReturnType<typeof admitSystoolCall>, { targets: null }>
}

test("§14.6 targets carry the exact resolved shape; a missing or unknown pin refuses with its fault", () => {
  const { root, view } = rig()
  const ok = admitted(admitSystoolCall(view, sys("sys_read"), { at: { block: root.id } }, undefined))
  assert.deepEqual(ok.targets, { at: root.id })
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), {}, undefined)).fault.code, "address_missing")
  const ghost = msg({ role: "user", parts: [{ kind: "text", text: "ghost" }] })
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), { at: { block: ghost.id } }, undefined)).fault.code, "block_unknown")
})

test("§8.3 sys_ref then sys_bind at {ref} is well-defined in one output — the overlay resolves it", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_ref"), { name: "code/x", at: { block: root.id } }, undefined))
  const bind = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "prefix/task", at: { ref: "code/x" } }, undefined))
  assert.deepEqual(bind.targets, { at: root.id })
})

test("§14.7 a sys_ref clear predicts: the same-output {ref} no longer resolves", () => {
  const { view } = rig()
  const clear = admitted(admitSystoolCall(view, sys("sys_ref"), { name: "code/x", at: null }, undefined))
  assert.deepEqual(clear.targets, {})
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), { at: { ref: "code/x" } }, undefined)).fault.code, "ref_unresolved")
})

test("§8.2 predictions hold identities only — the committed snapshot never moves", () => {
  const { view } = rig()
  admitted(admitSystoolCall(view, sys("sys_ref"), { name: "code/x" }, view.captured().headsInNameOrder()[0]?.tip))
  assert.equal(view.captured().ref("code/x" as never), undefined)
})

test("§15.2 the omitted-at default pins this pass's assistant block for sys_ref and sys_send; sys_read never defaults", () => {
  const { view, assistant } = rig()
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main" }, assistant.id))
  assert.deepEqual(send.targets, { at: assistant.id })
  assert.equal(refused(admitSystoolCall(view, sys("sys_send"), { to: "main" }, undefined)).fault.code, "no_same_step_assistant")
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), {}, assistant.id)).fault.code, "address_missing")
})

test("§17 Priors 2: a bare digest restores its tag, a husk unwraps, and the readings are named", () => {
  const { root, view } = rig()
  const bare = admitted(admitSystoolCall(view, sys("sys_read"), { at: root.id.slice("sha256:".length) }, undefined))
  assert.deepEqual(bare.targets, { at: root.id })
  assert.deepEqual(bare.readings, ["digest_tag_restored"])
  const husk = admitted(admitSystoolCall(view, sys("sys_read"), { at: { at: { block: root.id } } }, undefined))
  assert.deepEqual(husk.targets, { at: root.id })
  assert.deepEqual(husk.readings, ["husk_unwrapped"])
})

test("§17 Priors 3: what no enumerated reading disambiguates is refused with a mend", () => {
  const { view } = rig()
  const refusal = refused(admitSystoolCall(view, sys("sys_read"), { at: "surely-a-name" }, undefined))
  assert.equal(refusal.fault.code, "address_invalid")
  const detail = refusal.fault.detail
  assert.ok(isJsonObject(detail) && typeof detail["mend"] === "string")
})

test("§17 Priors 2: a value-embedded address on a reserved binding key lifts to at; an inert key keeps its value", () => {
  const { root, view } = rig()
  const lifted = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "prefix/task", value: { block: root.id } }, undefined))
  assert.deepEqual(lifted.targets, { at: root.id })
  assert.deepEqual(lifted.readings, ["value_lifted_to_at"])
  const inert = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "memory/x", value: { block: root.id } }, undefined))
  assert.deepEqual(inert.targets, {})
  assert.deepEqual(inert.readings, [])
})

test("§9.1 at admission: null clears alone and an empty bind refuses", () => {
  const { root, view } = rig()
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_bind"), { key: "a", value: null, at: { block: root.id } }, undefined)).fault.code,
    "binding_record_invalid",
  )
  assert.equal(refused(admitSystoolCall(view, sys("sys_bind"), { key: "a" }, undefined)).fault.code, "binding_record_invalid")
})

test("§14.7 an admitted sys_run reserves its predicted Head so a later sys_send resolves", () => {
  const { root, view, assistant } = rig()
  admitted(admitSystoolCall(view, sys("sys_run"), { at: { block: root.id }, name: "workers/one" }, undefined))
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "workers/one" }, assistant.id))
  assert.deepEqual(send.targets, { at: assistant.id })
})

test("§6.6 a taken head name refuses at admission; §7.1 a closed or unknown target refuses a send", () => {
  const { root, model, view, assistant } = rig()
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_run"), { at: { block: root.id }, name: "main" }, undefined)).fault.code,
    "head_name_taken",
  )
  assert.equal(refused(admitSystoolCall(view, sys("sys_send"), { to: "nowhere" }, assistant.id)).fault.code, "head_unknown")
  const mainState = model.head(headNameFrom("main"))
  assert.ok(mainState !== undefined)
  const closedModel = model.apply({ blocks: [], applyRefs: [], headChanges: [new Head(mainState).advance(mainState.tip, 0, [], true)] }, new Map())
  const closedView = new StepView(closedModel)
  closedView.addBlock(assistant)
  assert.equal(refused(admitSystoolCall(closedView, sys("sys_send"), { to: "main" }, assistant.id)).fault.code, "head_closed")
})

test("§14.5 a tools/* binding that projection would omit refuses at the write, naming the mend", () => {
  const { root, view } = rig()
  // the live tape's exact shape: a description bound with no implementation —
  // acked ok, projected never, and the machine's tool stayed a ghost
  const dead = refused(
    admitSystoolCall(view, sys("sys_bind"), { key: "tools/serper_search", value: { description: "Web search via Serper.dev" } }, undefined),
  )
  assert.equal(dead.fault.code, "tool_binding_invalid")
  assert.ok(JSON.stringify(dead.fault.detail).includes("code/<name>")) // the fault teaches the late-binding mend
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: "a string" }, undefined)).fault.code,
    "tool_binding_invalid",
  )
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/Broken", value: null }, undefined)).fault.code,
    "tool_binding_invalid", // a key whose suffix is no lawful ToolName can never project
  )
  // the lawful shapes stand: the declaration, the dial, the clear
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: { description: "d" }, at: { block: root.id } }, undefined))
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/sys_read", value: false }, undefined))
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: null }, undefined))
  // a non-tool namespace keeps §9.1's generic shapes untouched
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "notes/style", value: { any: "config" } }, undefined))
})
