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
import { admitSystoolCall, readStoreInput } from "../../machine/admission.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const sys = (name: string) => toolNameFrom(name)

const rig = () => {
  const root = msg({ role: "user", parts: [{ kind: "text", text: "root" }] })
  const model = StoreModel.empty().apply(
    { blocks: [root], headChanges: [Head.create(headNameFrom("main"), root.id)] },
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
  const ok = admitted(admitSystoolCall(view, sys("sys_load"), { key: root.id }, undefined))
  assert.deepEqual(ok.targets, { block: root.id })
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), {}, undefined)).fault.code, "key_missing")
  const ghost = msg({ role: "user", parts: [{ kind: "text", text: "ghost" }] })
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), { key: ghost.id }, undefined)).fault.code, "block_unknown")
})

test("§8.3 sys_store then sys_load in one output — the overlay resolves the key", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", block: root.id }, undefined))
  const load = admitted(admitSystoolCall(view, sys("sys_load"), { key: "notes/x" }, undefined))
  assert.deepEqual(load.targets, { block: root.id })
})

test("§14.7 a store clear predicts: the same-output key no longer resolves", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", block: root.id }, undefined))
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", value: null }, undefined))
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), { key: "notes/x" }, undefined)).fault.code, "key_unknown")
})

test("§8.2 predictions hold identities only — the committed snapshot never moves", () => {
  const { root, model, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", block: root.id }, undefined))
  assert.equal(model.head(headNameFrom("main"))?.tip, root.id)
})

test("§15.2 the omitted operand is the focus: this pass's message first, else the supplied register; sys_load never defaults", () => {
  const { view, assistant } = rig()
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main" }, assistant.id))
  assert.deepEqual(send.targets, { block: assistant.id })
  const prior = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main" }, undefined, { focus: assistant.id }))
  assert.deepEqual(prior.targets, { block: assistant.id })
  assert.equal(refused(admitSystoolCall(view, sys("sys_send"), { to: "main" }, undefined)).fault.code, "focus_empty")
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), {}, assistant.id)).fault.code, "key_missing")
})

test("§17 Priors 2: a bare digest restores its tag and a one-field husk unwraps to the one target", () => {
  const { root, view } = rig()
  const bare = admitted(admitSystoolCall(view, sys("sys_load"), { key: root.id.slice("sha256:".length) }, undefined))
  assert.deepEqual(bare.targets, { block: root.id })
  const husk = admitted(admitSystoolCall(view, sys("sys_load"), { key: { block: root.id } }, undefined))
  assert.deepEqual(husk.targets, { block: root.id })
  const pasted = admitted(admitSystoolCall(view, sys("sys_load"), { block: root.id }, undefined))
  assert.deepEqual(pasted.targets, { block: root.id })
  // the retired vocabulary is not an alias: `address` reads as nothing,
  // so the call refuses with the taught path instead of resolving
  const retired = refused(admitSystoolCall(view, sys("sys_load"), { address: root.id }, undefined))
  assert.equal(retired.fault.code, "key_missing")
})

test("§17 Priors 3: a lawful-looking name is a dangling key; garbage is refused with a mend", () => {
  const { view } = rig()
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), { key: "surely-a-name" }, undefined)).fault.code, "key_unknown")
  const refusal = refused(admitSystoolCall(view, sys("sys_load"), { key: "Not A Name!!" }, undefined))
  assert.equal(refusal.fault.code, "key_invalid")
  const detail = refusal.fault.detail
  assert.ok(isJsonObject(detail) && typeof detail["mend"] === "string")
})

test("§17 Priors 3 a dangling key refusal teaches the storing act, not a bare name", () => {
  const { view } = rig()
  const dangling = refused(admitSystoolCall(view, sys("sys_load"), { key: "notes/plan" }, undefined))
  assert.equal(dangling.fault.code, "key_unknown")
  assert.ok(JSON.stringify(dangling.fault.detail).includes("sys_store"), "the mend names the gesture that creates the key")
})

test("§17 Priors 2: a digest-valued value on a block-demanding key lifts to the pin; a free key keeps its value", () => {
  const { root, view } = rig()
  const lifted = admitted(admitSystoolCall(view, sys("sys_store"), { key: "window/after", value: root.id }, undefined))
  assert.deepEqual(lifted.targets, { block: root.id })
  const kept = admitted(admitSystoolCall(view, sys("sys_store"), { key: "memory/x", value: root.id }, undefined))
  assert.deepEqual(kept.targets, {})
})

test("§17 Priors 2: a JSON-encoded object in a string husk reads as the object on object-demanding keys", () => {
  const { root, view } = rig()
  const descriptor = { description: "web search", input: { type: "object", properties: {}, additionalProperties: false } }
  const husked = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: JSON.stringify(descriptor), block: root.id }, undefined),
  )
  assert.deepEqual(husked.targets, { block: root.id })
  const read = readStoreInput({ key: "tools/x", value: JSON.stringify(descriptor), block: root.id })
  assert.deepEqual(read.value, descriptor)
  const plain = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: "a string", block: root.id }, undefined))
  assert.equal(plain.fault.code, "tool_declaration_invalid")
  const free = readStoreInput({ key: "memory/x", value: JSON.stringify(descriptor) })
  assert.equal(typeof free.value, "string")
})

test("§17 Priors 2 a descriptor carrying its implementation INSIDE reads to the sibling shape", () => {
  const { root, view } = rig()
  const folded = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: { description: "d", block: root.id } }, undefined),
  )
  assert.deepEqual(folded.targets, { block: root.id })
  const read = readStoreInput({ key: "tools/x", value: { description: "d", block: root.id } })
  assert.deepEqual(read.value, { description: "d" })
  assert.equal(read.block, root.id)
})

test("§9.2 a boolean on a prefix key refuses at the write — there is no prefix dial; content and the clear stand", () => {
  const { view, assistant } = rig()
  const dial = refused(admitSystoolCall(view, sys("sys_store"), { key: "prefix/task", value: true }, assistant.id))
  assert.equal(dial.fault.code, "prefix_store_invalid")
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "prefix/task", value: "standing text" }, assistant.id))
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "prefix/task", value: null }, assistant.id))
})

test("§8.3 at admission: null clears alone; a bare free key takes the focus, else refuses teaching both acts", () => {
  const { root, view } = rig()
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", value: null, block: root.id }, undefined)).fault.code,
    "store_record_invalid",
  )
  assert.equal(refused(admitSystoolCall(view, sys("sys_store"), { key: "notes/x" }, undefined)).fault.code, "focus_empty")
  const { view: v2, assistant } = rig()
  const focused = admitted(admitSystoolCall(v2, sys("sys_store"), { key: "notes/x" }, assistant.id))
  assert.deepEqual(focused.targets, { block: assistant.id })
})

test("§14.7 an admitted sys_run reserves its predicted Head so a later sys_send resolves", () => {
  const { view, assistant } = rig()
  admitted(admitSystoolCall(view, sys("sys_run"), { name: "worker" }, assistant.id))
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "worker" }, assistant.id))
  assert.deepEqual(send.targets, { block: assistant.id })
})

test("§6.6 a taken head name refuses at admission; §7.1 an unknown target refuses a send", () => {
  const { view, assistant } = rig()
  assert.equal(refused(admitSystoolCall(view, sys("sys_run"), { name: "main" }, assistant.id)).fault.code, "head_name_taken")
  assert.equal(refused(admitSystoolCall(view, sys("sys_send"), { to: "nobody" }, assistant.id)).fault.code, "head_unknown")
})

test("§15.2/§14.5 a tools declaration acts on the focus; with nothing written the deictic refusal teaches", () => {
  const { view, assistant } = rig()
  const defaulted = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/serper_search", value: { description: "d" } }, assistant.id),
  )
  assert.deepEqual(defaulted.targets, { block: assistant.id })
  const { view: fresh } = rig()
  const unwritten = refused(
    admitSystoolCall(fresh, sys("sys_store"), { key: "tools/serper_search", value: { description: "d" } }, undefined),
  )
  assert.equal(unwritten.fault.code, "focus_empty")
})

test("§14.5/§17 Priors 3 a tools/* refusal is computed from the observed shape", () => {
  const { view, assistant } = rig()
  const bare = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/x" }, assistant.id))
  assert.equal(bare.fault.code, "tool_declaration_invalid")
  assert.ok(JSON.stringify(bare.fault.detail).includes("descriptor"))
})

test("§17 Priors 2 the empty-string value teaches the gesture that works under a strings-only emitter", () => {
  const { root, view } = rig()
  const empty = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/build_tool", value: "", block: root.id }, undefined),
  )
  assert.equal(empty.fault.code, "tool_declaration_invalid")
  const detail = JSON.stringify(empty.fault.detail)
  assert.ok(detail.includes("empty string"), "the refusal states what actually arrived")
  assert.ok(detail.includes("JSON text"), "the mend teaches the string-husk gesture")
  admitted(
    admitSystoolCall(
      view,
      sys("sys_store"),
      { key: "tools/build_tool", value: JSON.stringify({ description: "builds tools", input: { type: "object" } }), block: root.id },
      undefined,
    ),
  )
  const single = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/build_tool", value: "{'description':'d'}", block: root.id }, undefined),
  )
  assert.ok(JSON.stringify(single.fault.detail).includes("not valid JSON"))
})

test("§17 Priors 1-2 a tools/* schema reads charitably at the write; beyond reading refuses, naming each path", () => {
  const { root, view } = rig()
  const healed = readStoreInput({
    key: "tools/x",
    value: { description: "d", input: { type: "object", required: "query", additionalProperties: "false" } },
    block: root.id,
  })
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: healed.value as JsonValue, block: root.id }, undefined))
  const broken = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: { description: "d", input: { required: 42 } }, block: root.id }, undefined),
  )
  assert.equal(broken.fault.code, "tool_schema_invalid")
})

test("§14.1 the sys_* namespace is reserved at the write: a user declaration refuses; the dial and the clear stand", () => {
  const { root, view } = rig()
  const reserved = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/sys_search", value: { description: "d" }, block: root.id }, undefined),
  )
  assert.equal(reserved.fault.code, "tool_name_reserved")
  assert.ok(JSON.stringify(reserved.fault.detail).includes("another name"))
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/sys_load", value: false }, undefined))
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/sys_load", value: null }, undefined))
})

test("§14.1/§17 Priors 2 a descriptor name equal to the derived ToolName drops at the write; a differing one refuses", () => {
  const { root, view } = rig()
  const equal = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/search", value: { name: "search", description: "d" }, block: root.id }, undefined),
  )
  assert.deepEqual(equal.targets, { block: root.id })
  const conflict = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/search", value: { name: "other", description: "d" }, block: root.id }, undefined),
  )
  assert.equal(conflict.fault.code, "tool_name_conflict")
})

test("§9.1 window/after refuses content at the write: the focus stands, a value refuses, null clears", () => {
  const { view, assistant } = rig()
  const focused = admitted(admitSystoolCall(view, sys("sys_store"), { key: "window/after" }, assistant.id))
  assert.deepEqual(focused.targets, { block: assistant.id })
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_store"), { key: "window/after", value: "content" }, assistant.id)).fault.code,
    "window_after_invalid",
  )
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "window/after", value: null }, assistant.id))
})

test("§9.1 model/config is one inline ModelConfig at the write: a lawful object stands; a block or a wrong shape refuses pointedly", () => {
  const { root, view } = rig()
  admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "model/config", value: { model: { provider: "openai", model: "gpt-x" } } }, undefined),
  )
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_store"), { key: "model/config", block: root.id }, undefined)).fault.code,
    "model_config_invalid",
  )
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_store"), { key: "model/config", value: { modle: {} } }, undefined)).fault.code,
    "model_config_invalid",
  )
})

test("§10.18 model/config selects among the composed provider's models — a foreign provider refuses, naming the admitted", () => {
  const { view } = rig()
  const foreign = refused(
    admitSystoolCall(
      view,
      sys("sys_store"),
      { key: "model/config", value: { model: { provider: "acme", model: "m" } } },
      undefined,
      { providers: ["openrouter"] },
    ),
  )
  assert.equal(foreign.fault.code, "model_provider_unadmitted")
  assert.ok(JSON.stringify(foreign.fault.detail).includes("openrouter"))
  admitted(
    admitSystoolCall(
      view,
      sys("sys_store"),
      { key: "model/config", value: { model: { provider: "openrouter", model: "m" } } },
      undefined,
      { providers: ["openrouter"] },
    ),
  )
})

test("§17 Priors 3/4 an unknown digest one character from a known block names it — teaching, never healing", () => {
  const { root, view } = rig()
  const miss = (root.id.slice(0, -1) + (root.id.endsWith("0") ? "1" : "0")) as BlockId
  const refusal = refused(admitSystoolCall(view, sys("sys_load"), { key: miss }, undefined))
  assert.equal(refusal.fault.code, "block_unknown")
  const detail = refusal.fault.detail
  assert.ok(isJsonObject(detail) && isJsonObject(detail["nearest"]))
  assert.equal((detail["nearest"] as { block?: string })["block"], root.id)
})
