import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import type { Json } from "../tape/hash.ts"
import type { HeadId } from "../tape/block.ts"
import { TRAP_TABLE } from "../machine/instructions.ts"
import type { Context } from "../machine/compile.ts"
import { MemoryTape } from "../tape/tape.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { ScriptedModel, say, trap } from "../model/model.ts"
import {
  INSTRUCTION_WIRE,
  OpenAIChatModel,
  readCompletion,
  wireMessages,
  wireTools,
} from "../adapters/openai-chat.ts"
import type { Fetcher } from "../adapters/openai-chat.ts"
import { parseCatalog, readCatalog } from "../model/catalog.ts"
import { assembleModel } from "../model/assemble.ts"

/**
 * Adapter conformance (§4): vendor dialects die at the adapter — the
 * machine sees only the canonical vocabulary; the trap table projects
 * whole and narrows by the mask; pairing rides the machine's own topology.
 */

const main = "main" as HeadId

const CATALOG_PATH = join(import.meta.dirname, "..", "catalog", "models.yaml")

const vendorSays = (message: Json, finish: Json): Json => ({ choices: [{ message, finish_reason: finish }] })

test("every vendor stop spelling dies at the adapter — the four canonical stops come back", () => {
  assert.equal(readCompletion(vendorSays({ content: "done" }, "stop")).stop, "halt")
  assert.equal(readCompletion(vendorSays({ content: "cut " }, "length")).stop, "watchdog")
  assert.equal(readCompletion(vendorSays({ content: "" }, "content_filter")).stop, "policy")
  const trapped = readCompletion(
    vendorSays({ tool_calls: [{ id: "x", function: { name: "bind", arguments: '{"name":"a","value":null}' } }] }, "tool_calls"),
  )
  assert.equal(trapped.stop, "trap")
  assert.deepEqual(trapped.call, { tool: "bind", args: { name: "a", value: null } })
})

test("arguments read charitably — unparseable args pass through raw, a prefixed tool name strips", () => {
  const completion = readCompletion(
    vendorSays({ tool_calls: [{ function: { name: "functions.load", arguments: "not json" } }] }, "tool_calls"),
  )
  assert.equal(completion.call?.tool, "load")
  assert.equal(completion.call?.args, "not json") // the service reads charitably and teaches on the fault
})

test("the trap table projects whole and the wire never drifts from it — one witness pins both tables", () => {
  assert.deepEqual(Object.keys(INSTRUCTION_WIRE).sort(), Object.keys(TRAP_TABLE).sort())
  assert.equal(wireTools(undefined).length, Object.keys(TRAP_TABLE).length)
  const narrowed = wireTools(["bind", "send"]) as readonly { [key: string]: Json }[]
  assert.equal(narrowed.length, 2)
})

test("the compiler projects the mask — a masked head's context names exactly its tools", async () => {
  const tape = new MemoryTape()
  const model = new ScriptedModel([
    trap("bind", { name: "tools", value: ["bind", "send"] }),
    say("narrowed"),
    say("after mask"),
  ])
  const machine = new Machine(tape, model)
  const port = new Port(machine)
  port.boot(main, "begin")
  await machine.settle()
  port.deliver(main, "again")
  await machine.settle()
  const last = model.contexts[model.contexts.length - 1]
  assert.deepEqual(last?.tools, ["bind", "send"])
  assert.equal(model.contexts[0]?.tools, undefined) // unmasked: the whole table projects
})

test("pairing rides the machine's own topology — the wire call id is the trap output's tape address", () => {
  const context: Context = {
    system: [[{ kind: "text", text: "standing" }]] as unknown as Json[],
    messages: [
      { role: "user", content: [{ kind: "text", text: "hello" }] },
      { role: "assistant", stop: "trap", content: [], call: { tool: "load", args: { name: "doc" } } },
      { role: "result", call: "sha256:" + "a".repeat(64), content: [{ kind: "json", value: { loaded: "x" } }] },
      { role: "assistant", stop: "halt", content: [{ kind: "text", text: "done" }] },
    ] as unknown as Json[],
  }
  const wire = wireMessages(context) as readonly { [key: string]: Json }[]
  assert.equal(wire[0]?.["role"], "system")
  const assistant = wire.find((held) => held["role"] === "assistant" && held["tool_calls"] !== undefined)
  assert.ok(assistant !== undefined)
  const calls = assistant["tool_calls"] as readonly { [key: string]: Json }[]
  const id = calls[0]?.["id"]
  assert.equal(id, "a".repeat(64)) // the bare digest: the address inside the dialect's 64-char id cap
  const toolMessage = wire.find((held) => held["role"] === "tool")
  assert.ok(toolMessage !== undefined)
  assert.equal(toolMessage["tool_call_id"], id) // both sides carry the same address
})

test("a result whose trap fell outside the window renders as delivered information, never a broken wire pair", () => {
  const context: Context = {
    system: [],
    messages: [
      { role: "result", call: "sha256:" + "b".repeat(64), content: [{ kind: "text", text: "orphan" }] },
      { role: "user", content: [{ kind: "text", text: "next" }] },
    ] as unknown as Json[],
  }
  const wire = wireMessages(context) as readonly { [key: string]: Json }[]
  assert.ok(wire.every((held) => held["role"] !== "tool")) // no tool message without its call
  assert.equal(wire[0]?.["role"], "user")
  assert.equal(wire[0]?.["content"], "orphan")
})

test("the seated organ speaks the dialect end to end — request carries model, tools and the watchdog cap", async () => {
  let seen: { url: string; body: { [key: string]: Json } } | undefined
  const fetcher: Fetcher = (url, init) => {
    seen = { url, body: JSON.parse(init.body) as { [key: string]: Json } }
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify(vendorSays({ content: "wired" }, "stop"))),
    })
  }
  const model = new OpenAIChatModel({
    baseUrl: "https://example.test/v1",
    key: "k",
    wire: "vendor/model",
    maxTokensParam: "max_completion_tokens",
    maxOutput: 512,
    fetcher,
  })
  const completion = await model.complete(
    { system: [], messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }] as unknown as Json[] },
    { temperature: 0 },
  )
  assert.deepEqual(completion, { stop: "halt", content: [{ kind: "text", text: "wired" }] })
  assert.ok(seen !== undefined)
  assert.equal(seen.url, "https://example.test/v1/chat/completions")
  assert.equal(seen.body["model"], "vendor/model")
  assert.equal(seen.body["max_completion_tokens"], 512)
  assert.equal(seen.body["temperature"], 0)
  assert.equal((seen.body["tools"] as Json[]).length, Object.keys(TRAP_TABLE).length)
})

test("a wire refusal throws with the violated seam named — never an empty success", async () => {
  const fetcher: Fetcher = () =>
    Promise.resolve({ ok: false, status: 401, text: () => Promise.resolve('{"error":{"message":"bad key"}}') })
  const model = new OpenAIChatModel({ baseUrl: "https://example.test/v1", key: "k", wire: "m", maxTokensParam: "max_tokens", fetcher })
  await assert.rejects(model.complete({ system: [], messages: [] }, {}), /HTTP 401/)
})

test("the catalog reads whole — every entry resolves its provider; teachings name the mending act", () => {
  const catalog = readCatalog(CATALOG_PATH)
  assert.ok(catalog.models.size >= 4)
  for (const entry of catalog.models.values()) {
    assert.ok(catalog.providers.has(entry.provider.name))
    assert.equal(entry.provider.protocol, "openai-chat")
  }
  assert.throws(() => assembleModel(catalog, "no-such-model"), /not in the catalog — listed:/)
  assert.throws(() => assembleModel(catalog, "gpt-4o-mini", {}), /set OPENROUTER_API_KEY/)
  const seated = assembleModel(catalog, "gpt-4o-mini", { OPENROUTER_API_KEY: "k" })
  assert.ok(seated instanceof OpenAIChatModel)
  // vendor/model is the natural OpenRouter spelling: uncataloged ids ride that provider ad hoc
  assert.ok(assembleModel(catalog, "some-vendor/some-model", { OPENROUTER_API_KEY: "k" }) instanceof OpenAIChatModel)
})

test("a broken catalog refuses at the seam — unknown provider and unknown protocol teach", () => {
  assert.throws(
    () => parseCatalog("providers: {}\nmodels:\n  x:\n    provider: ghost\n    wire: g\n"),
    /unknown provider ghost/,
  )
  assert.throws(
    () => parseCatalog("providers:\n  p:\n    protocol: soap\n    base_url: u\n    auth_env: E\nmodels: {}\n"),
    /unknown protocol soap/,
  )
})
