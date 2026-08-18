import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { headNameFrom, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { decodeToolDescriptor } from "../../core/store.ts"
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
    { blocks: [root], headChanges: [Head.create(headNameFrom("main"), root.id)] },
    new Map(),
  )
  const view = new StepView(model)
  return { root, model, view }
}

const admitted = (call: ReturnType<typeof admitSystoolCall>) => {
  assert.ok(call.targets !== null, `expected admission, got ${call.targets === null ? call.fault.code : ""}`)
  return call as Exclude<ReturnType<typeof admitSystoolCall>, { targets: null }>
}

const refused = (call: ReturnType<typeof admitSystoolCall>) => {
  assert.equal(call.targets, null)
  return call as Extract<ReturnType<typeof admitSystoolCall>, { targets: null }>
}

test("§14.6 targets carry the exact resolved shape; a missing or unknown pin refuses with its fault", () => {
  const { root, view } = rig()
  const ok = admitted(admitSystoolCall(view, sys("sys_load"), { key: root.id }))
  assert.deepEqual(ok.targets, { block: root.id })
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), {})).fault.code, "key_missing")
  const ghost = msg({ role: "user", parts: [{ kind: "text", text: "ghost" }] })
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), { key: ghost.id })).fault.code, "block_unknown")
})

test("§8.3 sys_store then sys_load in one output — the overlay resolves the key", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", value: root.id }))
  const load = admitted(admitSystoolCall(view, sys("sys_load"), { key: "notes/x" }))
  assert.deepEqual(load.targets, { block: root.id })
})

test("§14.7 a store clear predicts: the same-output key no longer resolves", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", value: root.id }))
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", value: null }))
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), { key: "notes/x" })).fault.code, "key_unknown")
})

test("§8.3 predictions hold identities only — the committed snapshot never moves", () => {
  const { root, model, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", value: root.id }))
  assert.equal(model.head(headNameFrom("main"))?.tip, root.id)
})

test("§8.2 the value reader, reading one: a digest LINKS — zero copies, no minted block", () => {
  const { root, view } = rig()
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: root.id }))
  assert.deepEqual(send.targets, { block: root.id })
  assert.equal(send.minted, undefined)
})

test("§8.2/§14.13 one pointer vocabulary: graph:<address> in a value LINKS the same block, and dangling faults instead of minting the operator", () => {
  const { root, view } = rig()
  // the explicit spelling links exactly what the bare digest links
  const byId = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: `graph:${root.id}` }))
  assert.deepEqual(byId.targets, { block: root.id })
  assert.equal(byId.minted, undefined)
  // ...and the same for a standing key behind the prefix
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/prompt", value: root.id }))
  const byKey = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "graph:notes/prompt" }))
  assert.deepEqual(byKey.targets, { block: root.id })
  // explicit intent never degrades: a not-standing key behind graph:
  // faults, never a literal — and it KEEPS the key_unknown identity,
  // the one code the §8.3 set round retries (§14.13: one pointer
  // vocabulary, so the explicit spelling waits exactly as the bare one)
  const dangling = refused(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "graph:notes/never-stored" }))
  assert.equal(dangling.fault.code, "key_unknown")
  // §17 Priors 3: a path-shaped address teaches the files-field road — a
  // live model wrote graph:bin/pw-mcp-daemon.sh and the generic hint
  // never said the write had already pinned that path's block
  const pathShaped = refused(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "graph:bin/pw-mcp-daemon.sh" }))
  assert.equal(pathShaped.fault.code, "key_unknown")
  assert.ok(String((pathShaped.fault.detail as { hint: string }).hint).includes("files field"), "the path hint names the pinned road")
  // a graph:-prefixed string that is no address shape stays a literal
  const prose = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "graph: not an address" }))
  assert.equal((prose.minted ?? []).length, 1)
})

test("§14.13 one pointer vocabulary holds in the KEY position too — sys_load reads graph:<id> and graph:<key>", () => {
  const { root, view } = rig()
  // the machine taught graph: everywhere and then refused its own
  // spelling at sys_load on a live record ("a key is a path name")
  // while the model was reading a block it lawfully held
  const byId = admitted(admitSystoolCall(view, sys("sys_load"), { key: `graph:${root.id}` }))
  assert.deepEqual(byId.targets, { block: root.id })
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/prompt", value: root.id }))
  const byKey = admitted(admitSystoolCall(view, sys("sys_load"), { key: "graph:notes/prompt" }))
  assert.deepEqual(byKey.targets, { block: root.id })
})

test("§8.2 the value reader, reading two: a string equal to a STANDING key links that key's block", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/prompt", value: root.id }))
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "notes/prompt" }))
  assert.deepEqual(send.targets, { block: root.id })
  assert.equal(send.minted, undefined)
})

test("§8.2 the value reader, reading three: any other JSON is a LITERAL — the machine mints the content block", () => {
  const { view } = rig()
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "hello there" }))
  assert.ok(send.targets !== null)
  const minted = send.minted ?? []
  assert.equal(minted.length, 1)
  assert.equal(send.targets["block"], minted[0]?.id)
  const message = decodeMessage(minted[0]?.payload as JsonValue)
  assert.ok(message.role === "assistant" && message.parts[0]?.kind === "text" && message.parts[0].text === "hello there")
})

test("§8.2 a non-standing key-shaped string is a literal, not a fault — and an absent value refuses teaching the three readings", () => {
  const { view } = rig()
  const literal = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "notes/never-stored" }))
  assert.equal((literal.minted ?? []).length, 1)
  const missing = refused(admitSystoolCall(view, sys("sys_send"), { to: "main" }))
  assert.equal(missing.fault.code, "value_missing")
  assert.ok(JSON.stringify(missing.fault.detail).includes("sha256"))
})

test("§17 Priors 2: a bare digest restores its tag and a one-field husk unwraps to the one target", () => {
  const { root, view } = rig()
  const bare = admitted(admitSystoolCall(view, sys("sys_load"), { key: root.id.slice("sha256:".length) }))
  assert.deepEqual(bare.targets, { block: root.id })
  const husk = admitted(admitSystoolCall(view, sys("sys_load"), { key: { block: root.id } }))
  assert.deepEqual(husk.targets, { block: root.id })
  const pasted = admitted(admitSystoolCall(view, sys("sys_load"), { block: root.id }))
  assert.deepEqual(pasted.targets, { block: root.id })
  // the retired vocabulary is not an alias: `address` reads as nothing,
  // so the call refuses with the taught path instead of resolving
  const retired = refused(admitSystoolCall(view, sys("sys_load"), { address: root.id }))
  assert.equal(retired.fault.code, "key_missing")
})

test("§17 Priors 3: a lawful-looking name is a dangling key; garbage is refused with a hint", () => {
  const { view } = rig()
  assert.equal(refused(admitSystoolCall(view, sys("sys_load"), { key: "surely-a-name" })).fault.code, "key_unknown")
  const refusal = refused(admitSystoolCall(view, sys("sys_load"), { key: "Not A Name!!" }))
  assert.equal(refusal.fault.code, "key_invalid")
  const detail = refusal.fault.detail
  assert.ok(isJsonObject(detail) && typeof detail["hint"] === "string")
})

test("§17 Priors 3 a dangling key refusal teaches the storing act, not a bare name", () => {
  const { view } = rig()
  const dangling = refused(admitSystoolCall(view, sys("sys_load"), { key: "notes/plan" }))
  assert.equal(dangling.fault.code, "key_unknown")
  const detail = JSON.stringify(dangling.fault.detail)
  assert.ok(detail.includes("sys_store"), "the hint names the gesture that creates the key")
  // §17 Priors: the NEAREST lying road rides first — a live model asked
  // for the filename it had just written and surrendered into prose,
  // while the write result's files entry held the loadable block id
  assert.ok(detail.includes("block id") && detail.includes("files"), "the hint names the digest road a visible result already offers")
})

test("§14.1 a tools/* declaration is ONE call: the door mints the body and the canonical descriptor block", () => {
  const { view } = rig()
  const program = "#!/usr/bin/env node\nprocess.exit(0)\n"
  const stored = admitted(
    admitSystoolCall(view, sys("sys_store"), {
      key: "tools/search",
      value: { description: "web search", input: { type: "object", properties: {} }, body: program },
    }),
  )
  assert.ok(stored.targets !== null)
  const minted = stored.minted ?? []
  assert.equal(minted.length, 2) // the body block and the descriptor block
  const descriptor = minted.find((b) => b.id === stored.targets?.["block"])
  assert.ok(descriptor !== undefined, "the entry's block is the canonical descriptor")
  const decoded = decodeToolDescriptor(descriptor)
  const body = minted.find((b) => b.id === decoded.body)
  assert.ok(body !== undefined, "the descriptor's body names the minted implementation")
  const bodyMessage = decodeMessage(body.payload)
  assert.ok(bodyMessage.role === "assistant" && bodyMessage.parts[0]?.kind === "text" && bodyMessage.parts[0].text === program)
})

test("§14.1 a descriptor body links like every value: a digest wires the standing implementation, nothing re-mints", () => {
  const { root, view } = rig()
  const stored = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: { description: "d", body: root.id } }),
  )
  const minted = stored.minted ?? []
  assert.equal(minted.length, 1) // only the descriptor block
  const decoded = decodeToolDescriptor(minted[0] as Block)
  assert.equal(decoded.body, root.id)
})

test("§14.1 execution dereferences the descriptor; transfer moves it — the vector-table law", () => {
  const { view } = rig()
  const prompt = "You are a research agent."
  const stored = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/agent", value: { description: "d", body: prompt } }),
  )
  assert.ok(stored.targets !== null)
  const descriptorId = stored.targets["block"] as BlockId
  const bodyId = decodeToolDescriptor((stored.minted ?? []).find((b) => b.id === descriptorId) as Block).body
  // execution goes THROUGH the vector: run/spawn pin the implementation
  const run = admitted(admitSystoolCall(view, sys("sys_run"), { map: [{ key: "system", value: ["tools/agent"] }], name: "worker" }))
  assert.equal(run.targets !== null ? run.targets["system0"] : undefined, bodyId)
  const spawn = admitted(admitSystoolCall(view, sys("sys_spawn"), { value: descriptorId }))
  assert.equal(spawn.targets !== null ? spawn.targets["block"] : undefined, bodyId)
  // transfer moves the vector itself: the descriptor's closure is the tool
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "tools/agent" }))
  assert.equal(send.targets !== null ? send.targets["block"] : undefined, descriptorId)
  const load = admitted(admitSystoolCall(view, sys("sys_load"), { key: "tools/agent" }))
  assert.equal(load.targets !== null ? load.targets["block"] : undefined, descriptorId)
})

test("§14.1 descriptors do not chain: the door dereferences a body naming another tool; an imported chain refuses at execution", () => {
  const { view } = rig()
  const first = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/a", value: { description: "a", body: "#!/bin/sh\necho a" } }),
  )
  assert.ok(first.targets !== null)
  const aDescriptor = first.targets["block"] as BlockId
  const aBody = decodeToolDescriptor((first.minted ?? []).find((b) => b.id === aDescriptor) as Block).body
  // "same implementation as tools/a" is one link — the door hands a's BODY
  const second = admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/b", value: { description: "b", body: "tools/a" } }))
  assert.ok(second.targets !== null)
  const bDescriptor = decodeToolDescriptor((second.minted ?? [])[0] as Block)
  assert.equal(bDescriptor.body, aBody, "the door minted no chained descriptor")
  // an imported chain — a descriptor whose body IS a descriptor — refuses at execution
  const chained = msg({ role: "assistant", parts: [{ kind: "json", value: { description: "x", body: aDescriptor as string } }] }, [aDescriptor])
  view.addBlock(chained)
  const refusal = refused(admitSystoolCall(view, sys("sys_run"), { map: [{ key: "system", value: [chained.id] }], name: "w" }))
  assert.equal(refusal.fault.code, "descriptor_chained")
  assert.ok(JSON.stringify(refusal.fault.detail).includes("do not chain"))
  // ...and at the ADOPTION door too — a chained descriptor is
  // unrepresentable in the store from either side
  const adopted = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/chained", value: chained.id }))
  assert.equal(adopted.fault.code, "descriptor_chained")
})

test("§14.5 adoption: a value linking a canonical descriptor block wires the whole tool; a non-descriptor link refuses", () => {
  const { root, view } = rig()
  const first = admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: { description: "d", body: root.id } }))
  const descriptorId = first.targets !== null ? first.targets["block"] : undefined
  assert.ok(descriptorId !== undefined)
  const adopted = admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/mine", value: descriptorId }))
  assert.deepEqual(adopted.targets, { block: descriptorId })
  assert.equal(adopted.minted, undefined)
  const wrong = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/other", value: root.id }))
  assert.equal(wrong.fault.code, "tool_declaration_invalid")
  assert.ok(JSON.stringify(wrong.fault.detail).includes("descriptor"))
})

test("§17 Priors 2: a JSON-encoded object in a string husk reads as the object on object-demanding keys", () => {
  const { root, view } = rig()
  const descriptor = { description: "web search", input: { type: "object", properties: {}, additionalProperties: false }, body: root.id }
  const husked = admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: JSON.stringify(descriptor) }))
  assert.ok(husked.targets !== null)
  const minted = husked.minted ?? []
  const decoded = decodeToolDescriptor(minted[0] as Block)
  assert.equal(decoded.body, root.id)
  assert.equal(decoded.value["description"], "web search")
})

test("§8.4 a free key never reinterprets: JSON text stays a text literal, an object mints a json block", () => {
  const { view } = rig()
  const text = admitted(admitSystoolCall(view, sys("sys_store"), { key: "memory/x", value: '{"a":1}' }))
  const textBlock = (text.minted ?? [])[0]
  assert.ok(textBlock !== undefined)
  const textMessage = decodeMessage(textBlock.payload)
  assert.ok(textMessage.role === "assistant" && textMessage.parts[0]?.kind === "text" && textMessage.parts[0].text === '{"a":1}')
  const json = admitted(admitSystoolCall(view, sys("sys_store"), { key: "memory/y", value: { a: 1 } }))
  const jsonBlock = (json.minted ?? [])[0]
  assert.ok(jsonBlock !== undefined)
  const jsonMessage = decodeMessage(jsonBlock.payload)
  assert.ok(jsonMessage.role === "assistant" && jsonMessage.parts[0]?.kind === "json")
})

test("§8.4 the checkpoint key refuses every door — the fold's cache is the machine's own, and a written one would rewire the store by claim", () => {
  const { view } = rig()
  const write = refused(admitSystoolCall(view, sys("sys_store"), { key: "map/checkpoint", value: "anything" }))
  assert.equal(write.fault.code, "key_invalid")
  const clear = refused(admitSystoolCall(view, sys("sys_store"), { key: "map/checkpoint", value: null }))
  assert.equal(clear.fault.code, "key_invalid")
})

test("§9.2 a boolean on the context key refuses at the write — there is no prompt dial; a list, a single ref and the clear stand", () => {
  const { root, view } = rig()
  const dial = refused(admitSystoolCall(view, sys("sys_store"), { key: "system", value: true }))
  assert.equal(dial.fault.code, "system_store_invalid")
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "system", value: [root.id, "a literal standing rule"] }))
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "system", value: root.id }))
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "system", value: null }))
})

test("§9.2 a context declaration naming a call or result block refuses at the write — a prompt no projection could read is a brick", () => {
  const { root, view } = rig()
  const call = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: "sys_load", input: {}, targets: { block: root.id } },
    provenance: { kind: "model", data: null },
    parents: [root.id],
  })
  view.addBlock(call)
  const denied = refused(admitSystoolCall(view, sys("sys_store"), { key: "system", value: [call.id] }))
  assert.equal(denied.fault.code, "system_entry_invalid")
})

test("§8.3 the clear: value null yields empty targets; a missing value refuses", () => {
  const { view } = rig()
  const cleared = admitted(admitSystoolCall(view, sys("sys_store"), { key: "notes/x", value: null }))
  assert.deepEqual(cleared.targets, {})
  assert.equal(refused(admitSystoolCall(view, sys("sys_store"), { key: "notes/x" })).fault.code, "value_missing")
})

test("§14.7 an admitted sys_run reserves its predicted Head so a later sys_send resolves", () => {
  const { root, view } = rig()
  admitted(admitSystoolCall(view, sys("sys_run"), { value: root.id, name: "worker" }))
  const send = admitted(admitSystoolCall(view, sys("sys_send"), { to: "worker", value: root.id }))
  assert.deepEqual(send.targets, { block: root.id })
})

test("§6.6 a taken head name refuses at admission; §7.1 an unknown target refuses a send", () => {
  const { root, view } = rig()
  assert.equal(refused(admitSystoolCall(view, sys("sys_run"), { value: root.id, name: "main" })).fault.code, "head_name_taken")
  assert.equal(refused(admitSystoolCall(view, sys("sys_send"), { to: "nobody", value: root.id })).fault.code, "head_unknown")
})

test("§14.5/§17 Priors 3 a tools/* refusal is computed from the observed shape", () => {
  const { view } = rig()
  const bare = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/x" }))
  assert.equal(bare.fault.code, "tool_declaration_invalid")
  assert.ok(JSON.stringify(bare.fault.detail).includes("descriptor"))
  const bodiless = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: { description: "d" } }))
  assert.equal(bodiless.fault.code, "tool_declaration_invalid")
  const detail = JSON.stringify(bodiless.fault.detail)
  assert.ok(detail.includes("value.body"), "the computed refusal names exactly the missing field")
})

test("§17 Priors 2 the empty-string value teaches the gesture that works under a strings-only emitter", () => {
  const { root, view } = rig()
  const empty = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/build_tool", value: "" }))
  assert.equal(empty.fault.code, "tool_declaration_invalid")
  const detail = JSON.stringify(empty.fault.detail)
  assert.ok(detail.includes("empty string"), "the refusal states what actually arrived")
  assert.ok(detail.includes("JSON text"), "the hint teaches the string-husk gesture")
  admitted(
    admitSystoolCall(view, sys("sys_store"), {
      key: "tools/build_tool",
      value: JSON.stringify({ description: "builds tools", input: { type: "object" }, body: root.id }),
    }),
  )
  const single = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/build_tool", value: "{'description':'d'}" }))
  assert.ok(JSON.stringify(single.fault.detail).includes("descriptor"))
})

test("§17 Priors 1-2 a tools/* schema reads charitably at the write and only the canonical form is minted; beyond reading refuses", () => {
  const { root, view } = rig()
  const healed = admitted(
    admitSystoolCall(view, sys("sys_store"), {
      key: "tools/x",
      value: { description: "d", input: { type: "object", required: "query", additionalProperties: "false" }, body: root.id },
    }),
  )
  const decoded = decodeToolDescriptor((healed.minted ?? [])[0] as Block)
  const input = decoded.value["input"]
  assert.ok(isJsonObject(input))
  assert.deepEqual(input["required"], ["query"])
  assert.equal(input["additionalProperties"], false)
  const broken = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/x", value: { description: "d", input: { required: 42 }, body: root.id } }),
  )
  assert.equal(broken.fault.code, "tool_schema_invalid")
})

test("§14.1 the sys_* namespace is reserved at the write: a user declaration refuses; the dial stands, its clear is an unhide and refuses (§19.6)", () => {
  const { root, view } = rig()
  const reserved = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/sys_search", value: { description: "d", body: root.id } }),
  )
  assert.equal(reserved.fault.code, "tool_name_reserved")
  assert.ok(JSON.stringify(reserved.fault.detail).includes("another name"))
  const dial = admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/sys_load", value: false }))
  const dialBlock = (dial.minted ?? [])[0]
  assert.ok(dialBlock !== undefined, "the dial is a minted block like every entry")
  const unhide = refused(admitSystoolCall(view, sys("sys_store"), { key: "tools/sys_load", value: null }))
  assert.equal(unhide.fault.code, "tool_dial_monotone", "a clear over a standing false is amplification — the dial never returns by its holder's hand")
})

test("§14.1/§17 Priors 2 a descriptor name equal to the derived ToolName drops at the write; a differing one refuses", () => {
  const { root, view } = rig()
  const equal = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/search", value: { name: "search", description: "d", body: root.id } }),
  )
  const decoded = decodeToolDescriptor((equal.minted ?? [])[0] as Block)
  assert.equal(decoded.value["name"], undefined)
  const conflict = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/search", value: { name: "other", description: "d", body: root.id } }),
  )
  assert.equal(conflict.fault.code, "tool_name_conflict")
})

test("§9.1 window/after must LINK: a digest stands, a literal refuses, null clears", () => {
  const { root, view } = rig()
  const linked = admitted(admitSystoolCall(view, sys("sys_store"), { key: "window/after", value: root.id }))
  assert.deepEqual(linked.targets, { block: root.id })
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_store"), { key: "window/after", value: "content" })).fault.code,
    "window_after_invalid",
  )
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "window/after", value: null }))
})

test("§9.1 model/config: a lawful object mints the config block; a wrong shape or a non-config link refuses pointedly", () => {
  const { root, view } = rig()
  const stored = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "model/config", value: { model: { provider: "openai", model: "gpt-x" } } }),
  )
  assert.equal((stored.minted ?? []).length, 1)
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_store"), { key: "model/config", value: root.id })).fault.code,
    "model_config_invalid",
  )
  assert.equal(
    refused(admitSystoolCall(view, sys("sys_store"), { key: "model/config", value: { modle: {} } })).fault.code,
    "model_config_invalid",
  )
})

test("§10.18 model/config selects among the composed provider's models — a foreign provider refuses, naming the admitted", () => {
  const { view } = rig()
  const foreign = refused(
    admitSystoolCall(view, sys("sys_store"), { key: "model/config", value: { model: { provider: "acme", model: "m" } } }, {
      providers: ["openrouter"],
    }),
  )
  assert.equal(foreign.fault.code, "model_provider_unadmitted")
  assert.ok(JSON.stringify(foreign.fault.detail).includes("openrouter"))
  admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "model/config", value: { model: { provider: "openrouter", model: "m" } } }, {
      providers: ["openrouter"],
    }),
  )
})

test("§17 Priors 3/4 an unknown digest one character from a known block names it — teaching, never healing", () => {
  const { root, view } = rig()
  const miss = (root.id.slice(0, -1) + (root.id.endsWith("0") ? "1" : "0")) as BlockId
  const refusal = refused(admitSystoolCall(view, sys("sys_load"), { key: miss }))
  assert.equal(refusal.fault.code, "block_unknown")
  const detail = refusal.fault.detail
  assert.ok(isJsonObject(detail) && isJsonObject(detail["nearest"]))
  assert.equal((detail["nearest"] as { block?: string })["block"], root.id)
})

test("§14.13 THE DIGEST SHAPE FAULTS: a declared pointer with a malformed digest refuses on every road — never minted as the words a caller would hear", () => {
  // Witnessed live: a 65-hex memory-spelled digest slipped past the
  // strict parser, minted as the LITERAL "graph:sha256:…", and a voice
  // line read it aloud to the caller.
  const { view } = rig()
  const bad65 = `sha256:${"5d4c8a3e9b0e7f1c".repeat(4)}6`
  const graphed = refused(admitSystoolCall(view, sys("sys_send"), { to: "main", value: `graph:${bad65}` }))
  assert.equal(graphed.fault.code, "graph_pointer_unknown")
  assert.ok(String((graphed.fault.detail as { hint?: string }).hint).includes("65 hex characters"), "the hint counts the invention")
  const bare = refused(admitSystoolCall(view, sys("sys_send"), { to: "main", value: bad65 }))
  assert.equal(bare.fault.code, "block_ref_invalid", "the bare shape faults too — the prefix IS the claim")
  // prose that merely MENTIONS a digest stays the words it is
  const prose = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: `the id was sha256:abc — copy it from the record` }))
  assert.ok((prose.minted ?? []).length === 1, "prose around a digest mints as literal words")
  // the standing boundary holds: prose after the prefix (no address
  // SHAPE) stays literal — only the address-shaped string faults
  const prose2 = admitted(admitSystoolCall(view, sys("sys_send"), { to: "main", value: "graph:no such address!!" }))
  assert.ok((prose2.minted ?? []).length === 1)
})

test("§17 Priors a digest FAR from every known block is a memory-spelled invention — the refusal teaches the two real roads", () => {
  // Witnessed live: main invented a digest to forward its own words,
  // curl-hunted the graph on the bare refusal, and sent a caller the
  // WRONG block — its typo apology instead of its finished report.
  const { view } = rig()
  const invented = `sha256:${"f3b8a7c92d3e4a7b".repeat(4)}` as BlockId
  const refusal = refused(admitSystoolCall(view, sys("sys_load"), { key: invented }))
  assert.equal(refusal.fault.code, "block_unknown")
  const detail = refusal.fault.detail
  assert.ok(isJsonObject(detail) && detail["nearest"] === undefined, "a far miss names no nearest — it is no typo")
  const hint = String((detail as { hint?: string })["hint"] ?? "")
  assert.ok(hint.includes("never spelled from memory"), "the hint convicts the invention")
  assert.ok(hint.includes("write the words and rest"), "the hint teaches the resting road for own words")
})

test("§14.5/§17 a pinned FILE holding one JSON object IS the descriptor — write_file's 'store it' promise holds at the door", () => {
  // The witness: a live model wrote tools/pw-mcp.json, pinned it, and
  // named the pin as the store value — write_file's own ack teaches
  // "use that sha256 id as a value — store it" — and the door refused
  // twice ("not a canonical descriptor") until the model retyped the
  // whole descriptor inline, the very anti-retype law broken by the
  // road itself. The caller hydrates the bytes; the door reads them.
  const impl = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] })
  const text = JSON.stringify({ description: "one call into the daemon", body: impl.id })
  const pinnedBlob = CODEC.blobId(new TextEncoder().encode(text))
  const pinned = Block.create({
    type: BLOB_TYPE,
    payload: { blob: pinnedBlob, mediaType: "application/json", size: text.length },
    provenance,
    parents: [],
  })
  const root = msg({ role: "user", parts: [{ kind: "text", text: "root" }] })
  const model = StoreModel.empty().apply(
    { blocks: [root, impl, pinned], headChanges: [Head.create(headNameFrom("main"), root.id)] },
    new Map([[pinnedBlob as string, text.length]]),
  )
  const view = new StepView(model)
  const call = admitted(
    admitSystoolCall(view, sys("sys_store"), { key: "tools/pw", value: pinned.id }, { blobText: (blob) => (blob === (pinnedBlob as string) ? text : undefined) }),
  )
  const minted = call.minted ?? []
  assert.equal(minted.length, 1, "the door minted ONE canonical descriptor from the file's bytes")
  const descriptor = decodeToolDescriptor(minted[0] as Block)
  assert.equal(descriptor.body, impl.id)

  // bytes that are no JSON object refuse STATING the world — a pinned
  // FILE named by type, never a bare "not canonical"
  const raw = "just bytes"
  const binBlob = CODEC.blobId(new TextEncoder().encode(raw))
  const bin = Block.create({
    type: BLOB_TYPE,
    payload: { blob: binBlob, mediaType: "image/png", size: raw.length },
    provenance,
    parents: [],
  })
  const model2 = StoreModel.empty().apply(
    { blocks: [root, bin], headChanges: [Head.create(headNameFrom("main"), root.id)] },
    new Map([[binBlob as string, raw.length]]),
  )
  const view2 = new StepView(model2)
  const fail = refused(admitSystoolCall(view2, sys("sys_store"), { key: "tools/img", value: bin.id }, {}))
  assert.equal(fail.fault.code, "tool_declaration_invalid")
  assert.ok(isJsonObject(fail.fault.detail) && String(fail.fault.detail["observed"]).includes("pinned FILE (image/png)"))
})

test("§13.2 a command line whose FIRST word is a standing tool key refuses with the computed key+args hint — a live line hunted the filesystem and ran the seed source instead", () => {
  const { view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/gw", value: { description: "d", body: "#!/usr/bin/env node\nrun()" } }))
  // The disambiguated prior: the model meant the key-plus-args spawn.
  const refusal = refused(admitSystoolCall(view, sys("sys_spawn"), { value: "tools/gw --socket .mcp/x.sock -- npx -y thing" }))
  assert.equal(refusal.fault.code, "spawn_value_is_tool_command")
  const detail = refusal.fault.detail as { hint: { value: string; args: unknown } }
  assert.equal(detail.hint.value, "tools/gw")
  assert.deepEqual(detail.hint.args, ["--socket", ".mcp/x.sock", "--", "npx", "-y", "thing"], "the hint is computed from the observed line, not a generic sermon")
  // A quoted tail cannot be split blindly — the hint teaches the act instead.
  const quoted = refused(admitSystoolCall(view, sys("sys_spawn"), { value: 'tools/gw --title "My App"' }))
  assert.equal(quoted.fault.code, "spawn_value_is_tool_command")
  assert.equal(typeof (quoted.fault.detail as { hint: { args: unknown } }).hint.args, "string")
  // An ordinary command line stays the command lane's — no shell parser hides in charity.
  assert.ok(admitted(admitSystoolCall(view, sys("sys_spawn"), { value: "node server.js --port 8765" })).targets !== null)
  // A key alone stays the key road.
  assert.ok(admitted(admitSystoolCall(view, sys("sys_spawn"), { value: "tools/gw" })).targets !== null)
})

test("§12.8 the spawn view ask refuses junk at admission TEACHING the reservation — transport, offer and the ANNOUNCEMENTS road", () => {
  const { view } = rig()
  admitted(admitSystoolCall(view, sys("sys_store"), { key: "tools/app", value: { description: "d", body: "#!/bin/sh\napp" } }))
  const refusal = refused(admitSystoolCall(view, sys("sys_spawn"), { value: "tools/app", view: { transport: "cast" } }))
  assert.equal(refusal.fault.code, "spawn_view_invalid")
  const expected = (refusal.fault.detail as { expected: string }).expected
  assert.match(expected, /transport: "attach"/)
  assert.match(expected, /offer/)
  assert.match(expected, /ANNOUNCEMENTS/, "the refusal teaches where the offers stand")
  const offerless = refused(admitSystoolCall(view, sys("sys_spawn"), { value: "tools/app", view: { transport: "attach" } }))
  assert.equal(offerless.fault.code, "spawn_view_invalid", "a reservation-less attach ask has no representation")
})
