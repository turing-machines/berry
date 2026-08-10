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
import { admitSystoolCall, readBindingInput } from "../../machine/admission.ts"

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
  const ok = admitted(admitSystoolCall(view, sys("sys_read"), { address: { block: root.id } }, undefined))
  assert.deepEqual(ok.targets, { address: root.id })
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), {}, undefined)).fault.code, "address_missing")
  const ghost = msg({ role: "user", parts: [{ kind: "text", text: "ghost" }] })
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), { address: { block: ghost.id } }, undefined)).fault.code, "block_unknown")
})

test("§8.3 sys_ref then sys_bind at {ref} is well-defined in one output — the overlay resolves it", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_ref"), { name: "code/x", address: { block: root.id } }, undefined))
  const bind = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "prefix/task", address: { ref: "code/x" } }, undefined))
  assert.deepEqual(bind.targets, { address: root.id })
})

test("§14.7 a sys_ref clear predicts: the same-output {ref} no longer resolves", () => {
  const { view } = rig()
  const clear = admitted(admitSystoolCall(view, sys("sys_ref"), { name: "code/x", address: null }, undefined))
  assert.deepEqual(clear.targets, {})
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), { address: { ref: "code/x" } }, undefined)).fault.code, "ref_unresolved")
})

test("§8.2 predictions hold identities only — the committed snapshot never moves", () => {
  const { model, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_ref"), { name: "code/x" }, model.headsInNameOrder()[0]?.tip))
  assert.equal(model.ref("code/x" as never), undefined)
})

test("§15.2 the omitted-address default pins this pass's assistant block for sys_ref and sys_send; sys_read never defaults", () => {
  const { view, assistant } = rig()
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main" }, assistant.id))
  assert.deepEqual(send.targets, { address: assistant.id })
  assert.equal(refused(admitSystoolCall(view, sys("sys_send"), { to: "main" }, undefined)).fault.code, "no_same_step_assistant")
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), {}, assistant.id)).fault.code, "address_missing")
})

test("§17 Priors 2: a bare digest restores its tag and an address husk unwraps to the one target", () => {
  const { root, view } = rig()
  const bare = admitted(admitSystoolCall(view, sys("sys_read"), { address: root.id.slice("sha256:".length) }, undefined))
  assert.deepEqual(bare.targets, { address: root.id })
  const husk = admitted(admitSystoolCall(view, sys("sys_read"), { address: { address: { block: root.id } } }, undefined))
  assert.deepEqual(husk.targets, { address: root.id })
})

test("§17 Priors 3: what no enumerated reading disambiguates is refused with a mend", () => {
  const { view } = rig()
  // a lawful-looking bare name now reads as { ref } (Priors 2), so the
  // truthful refusal is ref_unresolved, not a shape complaint
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), { address: "surely-a-name" }, undefined)).fault.code, "ref_unresolved")
  const refusal = refused(admitSystoolCall(view, sys("sys_read"), { address: "Not A Name!!" }, undefined))
  assert.equal(refusal.fault.code, "address_invalid")
  const detail = refusal.fault.detail
  assert.ok(isJsonObject(detail) && typeof detail["mend"] === "string")
})

test("§17 Priors 2: a value-embedded address on a reserved binding key lifts to address; an inert key keeps its value", () => {
  const { root, view } = rig()
  const lifted = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "prefix/task", value: { block: root.id } }, undefined))
  assert.deepEqual(lifted.targets, { address: root.id })
  const inert = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "memory/x", value: { block: root.id } }, undefined))
  assert.deepEqual(inert.targets, {})
})

test("§17 Priors 2: a JSON-encoded object in a string husk reads as the object on object-demanding keys", () => {
  // the live tape: a constrained emitter stringified a whole descriptor
  // and the write refused three identical times while the model hunted
  // its own serializer
  const { root, view } = rig()
  const descriptor = { description: "web search", input: { type: "object", properties: {}, additionalProperties: false } }
  const husked = admitted(
    admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: JSON.stringify(descriptor), address: { block: root.id } }, undefined),
  )
  assert.deepEqual(husked.targets, { address: root.id })
  // the one reading stores the canonical object, never the husk
  const read = readBindingInput({ key: "tools/x", value: JSON.stringify(descriptor), address: { block: root.id } })
  assert.deepEqual(read.value, descriptor)
  // a plain string is no husk — still refused with the pointed fault
  const plain = refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: "a string", address: { block: root.id } }, undefined))
  assert.equal(plain.fault.code, "tool_binding_invalid")
  // an inert key never reinterprets — the husk stays a string value
  const inert = readBindingInput({ key: "memory/x", value: JSON.stringify(descriptor) })
  assert.equal(typeof inert.value, "string")
})

test("§9.6 a boolean on a prefix key refuses at the write — there is no prefix dial; content and the clear stand", () => {
  // the live tape: the tools/* dial vocabulary aimed at a prefix key
  // acked ok, projected the literal text "true" over the machine's own
  // instruction file and relinquished its seed ownership (§19.4)
  const { view } = rig()
  const dial = refused(admitSystoolCall(view, sys("sys_bind"), { key: "prefix/instructions/tools.md", value: true }, undefined))
  assert.equal(dial.fault.code, "prefix_binding_invalid")
  const detail = dial.fault.detail
  assert.ok(isJsonObject(detail) && typeof detail["mend"] === "string") // the refusal names the mend
  // inline text and the clear stay lawful standing-content gestures
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "prefix/note", value: "standing text" }, undefined))
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "prefix/note", value: null }, undefined))
})

test("§9.1 at admission: null clears alone and an empty bind refuses", () => {
  const { root, view } = rig()
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_bind"), { key: "a", value: null, address: { block: root.id } }, undefined)).fault.code,
    "binding_record_invalid",
  )
  assert.equal(refused(admitSystoolCall(view, sys("sys_bind"), { key: "a" }, undefined)).fault.code, "binding_record_invalid")
})

test("§14.7 an admitted sys_run reserves its predicted Head so a later sys_send resolves", () => {
  const { root, view, assistant } = rig()
  admitted(admitSystoolCall(view, sys("sys_run"), { address: { block: root.id }, name: "workers/one" }, undefined))
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "workers/one" }, assistant.id))
  assert.deepEqual(send.targets, { address: assistant.id })
})

test("§6.6 a taken head name refuses at admission; §7.1 a closed or unknown target refuses a send", () => {
  const { root, model, view, assistant } = rig()
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_run"), { address: { block: root.id }, name: "main" }, undefined)).fault.code,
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

test("§14.5/§17 Priors 3 a tools/* refusal is computed from the observed shape — received confirmed, the one defect named", () => {
  const { root, view } = rig()
  // the live tape's exact shape: a descriptor with no address — the fault
  // must confirm value WAS seen (the tape's model, never told, decided the
  // parser was dropping parameters) and name address alone, with its format
  const dead = refused(
    admitSystoolCall(view, sys("sys_bind"), { key: "tools/serper_search", value: { description: "Web search via Serper.dev" } }, undefined),
  )
  assert.equal(dead.fault.code, "tool_binding_invalid")
  const deadDetail = dead.fault.detail as { received: string[]; missing: string[] }
  assert.deepEqual(deadDetail.received, ["key", "value"]) // the machine states what arrived
  assert.deepEqual(deadDetail.missing, ["address"]) // and names ONLY the forgotten field
  assert.ok(JSON.stringify(dead.fault.detail).includes("code/<name>")) // with its exact format
  assert.ok(JSON.stringify(dead.fault.detail).includes("BESIDE")) // and its lawful place
  assert.ok(!JSON.stringify(dead.fault.detail).includes('"example"')) // no wall of unrelated shapes

  // address without value: the mirror case names value alone
  const addressOnly = refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", address: { block: root.id } }, undefined))
  const addressOnlyDetail = addressOnly.fault.detail as { received: string[]; missing: string[] }
  assert.deepEqual(addressOnlyDetail.received, ["key", "address"])
  assert.deepEqual(addressOnlyDetail.missing, ["value"])

  // a wrong-typed value states what was observed — "" and " " each
  // burned a pass on a live tape against the unconditional wall
  const stringValue = refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: "a string" }, undefined))
  assert.equal(stringValue.fault.code, "tool_binding_invalid")
  assert.ok(JSON.stringify(stringValue.fault.detail).includes('value: \\"a string\\"'))

  assert.equal(
    refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/Broken", value: null }, undefined)).fault.code,
    "tool_binding_invalid", // a key whose suffix is no lawful ToolName can never project
  )
  // the lawful shapes stand: the declaration, the dial, the clear
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: { description: "d" }, address: { block: root.id } }, undefined))
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/sys_read", value: false }, undefined))
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: null }, undefined))
  // a non-tool namespace keeps §9.1's generic shapes untouched
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "notes/style", value: { any: "config" } }, undefined))
  // a bare {key} sets nothing: BOTH missing fields named, and here — the
  // whole shape absent — the one complete example earns its place
  const bare = refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/search_web" }, undefined))
  assert.equal(bare.fault.code, "tool_binding_invalid")
  const bareDetail = bare.fault.detail as { received: string[]; missing: string[] }
  assert.deepEqual(bareDetail.received, ["key"])
  assert.deepEqual(bareDetail.missing, ["value", "address"])
  assert.ok(JSON.stringify(bare.fault.detail).includes('"example"'))
})

test("§17 Priors 2 a descriptor carrying its address INSIDE reads to the sibling shape — the live tape's exact bind", () => {
  const { root, view } = rig()
  // eight passes in a row died on this shape while the meaning was single
  const call = admitted(
    admitSystoolCall(
      view,
      sys("sys_bind"),
      {
        key: "tools/web_search",
        value: {
          description: "minimal",
          input: { type: "object", properties: { x: { type: "string" } }, required: ["x"], additionalProperties: false },
          address: { block: root.id },
        },
      },
      undefined,
    ),
  )
  assert.equal(call.targets["address"], root.id) // the inner address resolved as THE address
  // the stored record is canonical: address beside, never inside the descriptor
  const stored = readBindingInput({
    key: "tools/web_search",
    value: { description: "minimal", input: { type: "object", properties: {} }, address: "code/web_search" },
  })
  assert.equal(stored.address, "code/web_search")
  assert.equal((stored.value as { address?: unknown }).address, undefined)
  // an outer copy wins over the inner one (§17 Priors 2)
  const both = readBindingInput({
    key: "tools/web_search",
    value: { description: "minimal", address: "code/old" },
    address: "code/new",
  })
  assert.equal(both.address, "code/new")
  assert.equal((both.value as { address?: unknown }).address, undefined)
})

test("§17 Priors 1-2 a tools/* schema reads charitably at the write; beyond reading refuses, naming each path", () => {
  const { root, view } = rig()
  // the live tape's exact bind: required in the wrong carrier type, a
  // stringly boolean — blessed verbatim once, projected garbage forever
  admitted(
    admitSystoolCall(
      view,
      sys("sys_bind"),
      {
        key: "tools/serper_search",
        value: {
          description: "Web search via Serper.dev",
          input: { type: "object", properties: { query: { type: "string" } }, required: { item: "query" }, additionalProperties: "false" },
        },
        address: { block: root.id },
      },
      undefined,
    ),
  )
  const dead = refused(
    admitSystoolCall(
      view,
      sys("sys_bind"),
      { key: "tools/x", value: { description: "d", input: { type: "object", required: 42 } }, address: { block: root.id } },
      undefined,
    ),
  )
  assert.equal(dead.fault.code, "tool_schema_invalid")
  assert.ok(JSON.stringify(dead.fault.detail).includes("$.value.input.required")) // the defect names its exact path
  assert.ok(JSON.stringify(dead.fault.detail).includes("re-bind")) // and the mend
  // an inert key never reinterprets (§9.5): the same shape elsewhere stays a value
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "notes/schema", value: { input: { required: 42 } } }, undefined))
  // the handler shares the same reading, so only the canonical form is
  // ever stored and the ack echoes it — the canon is taught by success
  const stored = readBindingInput({
    key: "tools/serper_search",
    value: { description: "d", input: { required: { item: "query" }, additionalProperties: "false" } },
    address: { block: root.id },
  })
  const input = (stored.value as { input: { [k: string]: JsonValue } }).input
  assert.deepEqual(input["required"], ["query"])
  assert.equal(input["additionalProperties"], false)
})

test("§17 Priors 2 a bare name reads as { ref }: the plain string is the simplest lawful address", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_ref"), { name: "code/x", address: { block: root.id } }, undefined))
  const read = admitted(admitSystoolCall(view, sys("sys_read"), { address: "code/x" }, undefined))
  assert.deepEqual(read.targets, { address: root.id }) // the pin is the canonical reading's
  // the united bind form models keep reaching for now just works
  const bind = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/x", value: { description: "d" }, address: "code/x" }, undefined))
  assert.deepEqual(bind.targets, { address: root.id })
  // what is neither a digest nor a lawful name still refuses, naming both forms
  assert.equal(refused(admitSystoolCall(view, sys("sys_read"), { address: "not a name!!" }, undefined)).fault.code, "address_invalid")
})

test("§15.2 sys_spawn joins the omitted-address default: the same-Step assistant message is the program", () => {
  const { view, assistant } = rig()
  const inline = admitted(admitSystoolCall(view, sys("sys_spawn"), {}, assistant.id))
  assert.deepEqual(inline.targets, { address: assistant.id }) // the one-liner just written IS the program — no shell, no fabricated address
  assert.equal(refused(admitSystoolCall(view, sys("sys_spawn"), {}, undefined)).fault.code, "no_same_step_assistant")
})

test("§14.1 the sys_* namespace is reserved at the write: a user declaration refuses; the dial and the clear stand", () => {
  const { root, view } = rig()
  const reserved = refused(
    admitSystoolCall(view, sys("sys_bind"), { key: "tools/sys_search", value: { description: "d" }, address: { block: root.id } }, undefined),
  )
  assert.equal(reserved.fault.code, "tool_name_reserved")
  assert.ok(JSON.stringify(reserved.fault.detail).includes("another name")) // the mend names the act
  // an ungranted hardware name refuses the same way — meaning must not
  // change the day the capability is granted (§17.4)
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/sys_spawn", value: { description: "d" }, address: { block: root.id } }, undefined)).fault.code,
    "tool_name_reserved",
  )
  // address-only on a sys_* key is the same dead wiring, refused as reserved
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_bind"), { key: "tools/sys_read", address: { block: root.id } }, undefined)).fault.code,
    "tool_name_reserved",
  )
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/sys_read", value: false }, undefined)) // the hide (§14.3)
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "tools/sys_read", value: null }, undefined)) // the clear
})

test("§14.1/§17 Priors 2 a descriptor name equal to the derived ToolName drops at the write; a differing one refuses", () => {
  const { root, view } = rig()
  admitted(
    admitSystoolCall(view, sys("sys_bind"), { key: "tools/search", value: { name: "search", description: "d" }, address: { block: root.id } }, undefined),
  )
  const stored = readBindingInput({ key: "tools/search", value: { name: "search", description: "d" }, address: { block: root.id } })
  assert.equal((stored.value as { name?: unknown }).name, undefined) // the stored record carries no second copy
  const conflict = refused(
    admitSystoolCall(view, sys("sys_bind"), { key: "tools/search", value: { name: "other", description: "d" }, address: { block: root.id } }, undefined),
  )
  assert.equal(conflict.fault.code, "tool_name_conflict")
  assert.ok(JSON.stringify(conflict.fault.detail).includes("tools/other")) // the mend is computed from the observed name
})

test("§9.5 window/after refuses content at the write: an address stands, a value refuses, an address-shaped value lifts", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "window/after", address: { block: root.id } }, undefined))
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "window/after", value: null }, undefined)) // the clear
  const lifted = admitted(admitSystoolCall(view, sys("sys_bind"), { key: "window/after", value: root.id }, undefined))
  assert.deepEqual(lifted.targets, { address: root.id }) // §17 Priors 2: the embedded address lifts
  const content = refused(admitSystoolCall(view, sys("sys_bind"), { key: "window/after", value: "some text" }, undefined))
  assert.equal(content.fault.code, "window_after_invalid")
  const detail = content.fault.detail as { received: string[] }
  assert.deepEqual(detail.received, ["key", "value"]) // computed from the observed shape (§14.10)
})

test("§9.5 model/config is one inline ModelConfig at the write: a lawful object stands; an address or a wrong shape refuses pointedly", () => {
  const { root, view } = rig()
  admitted(
    admitSystoolCall(view, sys("sys_bind"), { key: "model/config", value: { model: { provider: "openrouter", model: "x/y" } } }, undefined),
  )
  admitted(admitSystoolCall(view, sys("sys_bind"), { key: "model/config", value: null }, undefined)) // the clear
  const addressed = refused(admitSystoolCall(view, sys("sys_bind"), { key: "model/config", address: { block: root.id } }, undefined))
  assert.equal(addressed.fault.code, "model_config_invalid")
  assert.ok(JSON.stringify(addressed.fault.detail).includes("no address"))
  const wrong = refused(admitSystoolCall(view, sys("sys_bind"), { key: "model/config", value: { model: "gpt" } }, undefined))
  assert.equal(wrong.fault.code, "model_config_invalid")
  assert.ok(JSON.stringify(wrong.fault.detail).includes("provider")) // the expected shape is stated
})

test("§17 Priors 2 sibling fields folded into the address object unfold to their canonical place, an outer copy winning", () => {
  const { root, view } = rig()
  const folded = admitted(
    admitSystoolCall(view, sys("sys_bind"), { address: { block: root.id, key: "memory/spot", value: 7 } }, undefined),
  )
  assert.deepEqual(folded.targets, { address: root.id })
  const stored = readBindingInput({ address: { block: root.id, key: "memory/spot", value: 7 } })
  assert.equal(stored.key, "memory/spot")
  assert.equal(stored.value, 7) // the siblings landed in their canonical place
  const outer = readBindingInput({ key: "memory/outer", address: { block: root.id, key: "memory/inner" } })
  assert.equal(outer.key, "memory/outer") // the outer copy wins
  // an address emptied by the unfold drops instead of standing as {}
  const emptied = readBindingInput({ address: { key: "memory/bare", value: 1 } })
  assert.equal(emptied.address, undefined)
  assert.equal(emptied.key, "memory/bare")
})

test("§17 Priors 2 a JSON-encoded address inside a string husk IS the address — the live tape's refused shape", () => {
  // a live machine sent address: "{\"ref\":\"code/web_search\"}" — the address
  // object JSON-encoded into a string — and the refusal cost it the pass
  const { view, assistant } = rig()
  const husk = admitted(
    admitSystoolCall(view, sys("sys_ref"), { name: "code/x", address: `{"block":"${assistant.id}"}` }, assistant.id),
  )
  assert.deepEqual(husk.targets, { address: assistant.id })
  // a doubly-encoded bare name unwraps the same way
  const quoted = admitted(admitSystoolCall(view, sys("sys_read"), { address: `"${assistant.id}"` }, undefined))
  assert.deepEqual(quoted.targets, { address: assistant.id })
  // a string no reading disambiguates still refuses with the mend
  const garbage = refused(admitSystoolCall(view, sys("sys_read"), { address: "{not json" }, undefined))
  assert.equal(garbage.fault.code, "address_invalid")
})

test("§17 Priors 3/4 an unknown digest one character from a known block names it — teaching, never healing", () => {
  // a live machine copied one hex digit wrong, read a bare dead end,
  // decided the digest path was impossible and hunted its own bytes
  // through a forty-block ritual — the machine held the answer all along
  const { view, assistant } = rig()
  const last = assistant.id.slice(-1)
  const typo = assistant.id.slice(0, -1) + (last === "0" ? "1" : "0")
  const miss = refused(admitSystoolCall(view, sys("sys_read"), { address: typo }, undefined))
  assert.equal(miss.fault.code, "block_unknown")
  const detail = miss.fault.detail
  assert.ok(isJsonObject(detail))
  const nearest = detail["nearest"]
  assert.ok(isJsonObject(nearest), "the refusal names the nearest known block")
  assert.equal(nearest["block"], assistant.id)
  assert.equal(nearest["differs"], 1)
  assert.ok(isJsonObject(nearest["nature"])) // the named block's nature rides with the teaching
  // a digest far from every known block stays a bare refusal — no guess
  const far = refused(admitSystoolCall(view, sys("sys_read"), { address: `sha256:${"f".repeat(64)}` }, undefined))
  assert.equal(far.fault.code, "block_unknown")
  assert.ok(isJsonObject(far.fault.detail))
  assert.equal("nearest" in far.fault.detail, false)
})

test("§17 Priors 3 a dangling ref refusal teaches the naming act, not a bare name", () => {
  // the live tape's first bind carried address: "code/web_search" before any
  // sys_ref — the bare {ref} detail taught nothing about the mend
  const { view } = rig()
  const dangling = refused(admitSystoolCall(view, sys("sys_read"), { address: "code/nope" }, undefined))
  assert.equal(dangling.fault.code, "ref_unresolved")
  const text = JSON.stringify(dangling.fault.detail)
  assert.ok(text.includes("sys_ref"), "the mend names the creating gesture")
  assert.ok(text.includes("re-send"), "the mend names the recovery")
})

test("§10.18 model/config selects among the composed provider's models — a foreign provider refuses at the write, naming the admitted", () => {
  const { view } = rig()
  const facts = { providers: ["openrouter"] }
  const foreign = refused(
    admitSystoolCall(view, sys("sys_bind"), { key: "model/config", value: { model: { provider: "openai", model: "gpt-5" } } }, undefined, facts),
  )
  assert.equal(foreign.fault.code, "model_provider_unadmitted")
  const detail = foreign.fault.detail
  assert.ok(isJsonObject(detail))
  assert.equal(detail["observed"], "openai") // §14.10: the refusal names the observed provider
  assert.deepEqual(detail["admitted"], ["openrouter"]) // and lists the admitted ones
  const home = admitted(
    admitSystoolCall(view, sys("sys_bind"), { key: "model/config", value: { model: { provider: "openrouter", model: "some/model" } } }, undefined, facts),
  )
  assert.deepEqual(home.targets, {})
  // an unfenced rig (no providers supplied) admits any provider — embedded use
  const unfenced = admitted(
    admitSystoolCall(view, sys("sys_bind"), { key: "model/config", value: { model: { provider: "openai", model: "gpt-5" } } }, undefined),
  )
  assert.deepEqual(unfenced.targets, {})
})
