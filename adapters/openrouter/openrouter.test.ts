import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../stores/memory.ts"
import { Address } from "../../machine/record/address.ts"
import { Block } from "../../machine/record/block.ts"
import { canonicalBytes, parseCanonical, type Json } from "../../machine/record/canonical.ts"
import { Record } from "../../machine/record/record.ts"
import { Budget } from "../../machine/control/budget.ts"
import { Control } from "../../machine/control/control.ts"
import { Grant } from "../../machine/control/grant.ts"
import type { Clock, Owner } from "../../machine/control/ports.ts"
import type { Outcome } from "../../machine/control/outcome.ts"
import { Contract, readText, textBlock } from "../../machine/components/contract.ts"
import { Registry } from "../../machine/components/registry.ts"
import { contextBlock, itemBlock, itemsBlock } from "../../machine/compile/context.ts"
import { RoutineOwner } from "../../routines/owner.ts"
import { Routine, type RoutineFields } from "../../routines/routine.ts"
import { chatRequest, render } from "./compile.ts"
import { OpenRouterGenerator } from "./generator.ts"

const json = (value: Json): Block => new Block(canonicalBytes(value), [])
const clock: Clock = { now: () => 0, after: (_, wake) => { const handle = setImmediate(wake); return () => clearImmediate(handle) } }

type Reply = Json | Readonly<{ status: number; body: Json }> | (() => Promise<Json>)

/** A router that answers from a script and keeps every request it received, raw and parsed. A reply given as a
 * function answers only when its promise settles. */
const scripted = (replies: Reply[]): { fetch: typeof fetch; requests: Array<{ [key: string]: Json }>; raw: string[] } => {
  const requests: Array<{ [key: string]: Json }> = []
  const raw: string[] = []
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    raw.push(String(init!.body))
    requests.push(JSON.parse(String(init!.body)) as { [key: string]: Json })
    const next = replies.shift()
    if (next === undefined) throw new Error("the script has no more replies")
    const reply = typeof next === "function" ? await next() : next
    const status = typeof reply === "object" && reply !== null && "status" in reply ? reply as { status: number; body: Json } : { status: 200, body: reply as Json }
    return new Response(JSON.stringify(status.body), { status: status.status, headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  return { fetch, requests, raw }
}

const completion = (message: { [key: string]: Json }, finish = "stop"): Json => ({
  id: "gen-1", model: "test/model-2026", provider: "TestHost",
  choices: [{ message: { role: "assistant", content: null, ...message }, finish_reason: finish }],
  usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 }, cost: 0.00012 },
})
const toolCall = (id: string, name: string, args: string): Json => ({ id, type: "function", function: { name, arguments: args } })

const KEY = "sk-test-key-never-recorded"
const FETCH = new Contract({ name: "web_fetch", description: "Fetch a web page.", input: { type: "object", required: ["url"], properties: { url: { type: "string" } } } })

/** One machine: a generator through the scripted router, a page fetcher, and one routine on them. */
const assemble = (replies: Reply[], fields: Partial<RoutineFields> = {}, fetchPage?: (url: string) => Promise<void>) => {
  const { fetch, requests, raw } = scripted(replies)
  const registry = new Registry()
  const generator = new Contract({ name: "generate", description: "Generate the next step of a conversation." })
  registry.add(generator, { executor: new OpenRouterGenerator({ key: KEY, route: { wire: "test/model" }, fetch }) })
  const page = json({ text: "page text" })
  registry.add(FETCH, {
    executor: {
      delivery: "at-least-once", effect: "read",
      perform: async invocation => {
        await fetchPage?.((parseCanonical(invocation.read(invocation.argument)!.data()) as { url: string }).url)
        return { outcome: "result", value: page.address, blocks: [page] }
      },
    },
  })
  const routine = new Routine({ name: "research", description: "Research a question.", text: "Answer from the page.", tools: ["web_fetch"], ...fields })
  const owner = new RoutineOwner(routine, generator.address, routine.tools.length === 0 ? [] : [FETCH])
  registry.add(routine.contract, { owner, wants: owner.wants })
  const store = new MemoryStore()
  const record = Record.open(store)
  const errors: unknown[] = []
  const control = Control.open({ record, components: registry, clock, onError: error => errors.push(error) })
  return { registry, record, store, control, requests, raw, routine, owner, errors }
}

/** A code owner that calls one target once and keeps the fate. */
const caller = (target: Address, argument: Block): { owner: Owner; fate: () => Outcome | undefined } => {
  let fate: Outcome | undefined
  return {
    owner: {
      ready: () => true,
      turn: input => {
        if (input.last === undefined) return { blocks: [argument], outgoing: [{ call: target, argument: argument.address }] }
        const arrived = input.inbox.find(arrival => arrival.kind === "fate")
        if (arrived?.kind === "fate") fate = arrived.outcome
        return {}
      },
    },
    fate: () => fate,
  }
}

const openCaller = (machine: ReturnType<typeof assemble>, argument: Block) => {
  const root = caller(machine.routine.contract.address, argument)
  const self = new Contract({ name: "caller", description: "Calls the routine." })
  machine.registry.add(self, { owner: root.owner, wants: [] })
  const seed = textBlock("")
  machine.control.open({ owner: self.address, argument: seed.address, grant: new Grant([machine.routine.contract.address, ...machine.owner.wants]), budget: new Budget({}), blocks: [...machine.registry.blocks(), seed] })
  return root
}

test("stage 3 renders a context as a Chat Completions request", () => {
  const blocks = new Map<string, Block>()
  const keep = (block: Block): Address => { blocks.set(block.address.toString(), block); return block.address }
  const summarize = new Contract({ name: "summarize", description: "Summarize a text." })
  const question = keep(textBlock("Summarize the page."))
  const args = keep(json({ url: "https://example.com" }))
  const answer = keep(itemBlock({ kind: "assistant", text: undefined, calls: [{ id: "call_1", name: "web_fetch", arguments: args }], stop: "tool_calls", served: {} }))
  const cut = keep(json({ control: "the call's deadline passed" }))
  const task = "ab".repeat(32)
  const ended = keep(itemBlock({ kind: "user", content: keep(textBlock("Done.")), source: `session:${task}` }))
  const items = keep(itemsBlock(undefined, [keep(itemBlock({ kind: "user", content: question, source: undefined })), answer, keep(itemBlock({ kind: "result", id: "call_1", outcome: "deadline", content: cut })), ended]))
  const instructions = keep(textBlock("Be brief."))
  for (const contract of [FETCH, summarize]) keep(contract.block)
  const output: Json = { type: "object", required: ["summary"] }
  const context = contextBlock({ instructions, tools: [FETCH.address, summarize.address], items, output, effort: "low" })
  const request = chatRequest(address => blocks.get(address.toString()), { instructions, tools: [FETCH.address, summarize.address], items, output, effort: "low" }, { wire: "vendor/model", order: ["HostA"] }) as { [key: string]: Json }
  assert.ok(context.edges.length > 0)
  assert.deepEqual(request["messages"], [
    { role: "system", content: `Be brief.\n\nYour final answer must be JSON matching this schema: {"required":["summary"],"type":"object"}` },
    { role: "user", content: "Summarize the page." },
    { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "web_fetch", arguments: '{"url":"https://example.com"}' } }] },
    { role: "tool", tool_call_id: "call_1", content: '{"detail":"{\\"control\\":\\"the call\'s deadline passed\\"}","outcome":"deadline"}' },
    { role: "user", content: `{"ended":"Done.","session":"${task}"}` },
  ])
  assert.deepEqual((request["tools"] as Json[])[1], { type: "function", function: { name: "summarize", description: "Summarize a text.", parameters: { type: "object", properties: { text: { type: "string" } } } } }, "a tool without input takes one text parameter")
  assert.equal(request["response_format"], undefined, "with tools offered, the schema travels in the instruction")
  assert.deepEqual(request["reasoning"], { effort: "low" })
  assert.deepEqual(request["provider"], { order: ["HostA"], allow_fallbacks: true, require_parameters: true })
  assert.match(render(new Block(Uint8Array.of(0xff, 0x00), [])), /^\[2 bytes of binary content at [0-9a-f]{64}\]$/, "raw bytes never reach the target")
})

test("a called routine asks the model, runs the tool it chose, and returns the answer, with the prefix stable byte for byte", async () => {
  const machine = assemble([
    completion({ tool_calls: [toolCall("call_1", "web_fetch", '{"url": "https://example.com"}')] }, "tool_calls"),
    completion({ content: "The page says: page text." }),
  ])
  const root = openCaller(machine, textBlock("What does the page say?"))
  await machine.control.settled()

  assert.deepEqual(machine.errors, [])
  const [first, second] = machine.requests as [{ [key: string]: Json }, { [key: string]: Json }]
  assert.deepEqual(first["messages"], [{ role: "system", content: "Answer from the page." }, { role: "user", content: "What does the page say?" }])
  assert.deepEqual((first["tools"] as Json[]).length, 1)
  const later = second["messages"] as Json[]
  const shared = machine.raw[0]!.slice(0, machine.raw[0]!.indexOf(JSON.stringify(first["messages"])) + JSON.stringify(first["messages"]).length - 1)
  assert.ok(machine.raw[1]!.startsWith(shared), "the second request begins with the first request's bytes, up to its last message")
  assert.deepEqual(later.slice(2), [
    { role: "assistant", content: null, tool_calls: [toolCall("call_1", "web_fetch", '{"url":"https://example.com"}')] },
    { role: "tool", tool_call_id: "call_1", content: '{"text":"page text"}' },
  ])
  const fate = root.fate()
  assert.equal(fate?.kind, "result")
  assert.equal(readText(machine.record.get(fate!.value!)!), "The page says: page text.")
  for (const address of machine.store.addresses()) {
    assert.ok(!new TextDecoder().decode(machine.store.read(address)).includes(KEY), "the key never enters the record")
  }
})

test("a final answer that breaks the routine's output is refused back into the same session, and the corrected one returns", async () => {
  const output: Json = { type: "object", required: ["answer"], properties: { answer: { type: "string" } } }
  const machine = assemble([completion({ content: "Forty-two." }), completion({ content: '{"answer": 42}' }), completion({ content: '{"answer": "42"}' })], { tools: [], output })
  const root = openCaller(machine, textBlock("What is the answer?"))
  await machine.control.settled()

  const [first, second] = machine.requests as [{ [key: string]: Json }, { [key: string]: Json }]
  assert.deepEqual(first["response_format"], { type: "json_schema", json_schema: { name: "answer", strict: false, schema: output } }, "without tools, the schema is enforced natively")
  const refusal = (second["messages"] as Array<{ role: string; content: string }>).at(-1)!
  assert.equal(refusal.role, "user")
  assert.deepEqual(JSON.parse(refusal.content), { output, refused: "the final answer is not JSON" })
  const mismatch = (machine.requests[2]!["messages"] as Array<{ role: string; content: string }>).at(-1)!
  assert.deepEqual(JSON.parse(mismatch.content), { output, refused: "/answer: expected string, found integer" }, "JSON of the wrong shape is refused with the field that is wrong")
  assert.deepEqual(parseCanonical(machine.record.get(root.fate()!.value!)!.data()), { answer: "42" })
})

test("a root session keeps its answer and waits; the next message continues the same conversation", async () => {
  const machine = assemble([completion({ content: "Hello." }), completion({ content: "Again, hello." })], { tools: [] })
  const hi = textBlock("Hi")
  const session = machine.control.open({ owner: machine.routine.contract.address, argument: hi.address, grant: new Grant(machine.owner.wants), budget: new Budget({}), blocks: [...machine.registry.blocks(), hi] })
  await machine.control.settled()
  assert.ok(!machine.control.session(session)!.closed, "a root has no caller to return to")

  const again = textBlock("Say it again")
  machine.control.deliver(session, again.address, "chat", [again])
  await machine.control.settled()
  assert.deepEqual(machine.requests[1]!["messages"], [
    { role: "system", content: "Answer from the page." },
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello." },
    { role: "user", content: "Say it again" },
  ])
  assert.deepEqual(machine.control.session(session)!.spent, { calls: 2, token_cached: 8, token_in: 20, token_out: 10, usd_micro: 240 })
})

test("a router error is the model call's fate, and the routine's caller hears the failure", async () => {
  const machine = assemble([{ status: 429, body: { error: { code: 429, message: "rate limited" } } }], { tools: [] })
  const root = openCaller(machine, textBlock("Anything"))
  await machine.control.settled()
  const fate = root.fate()
  assert.equal(fate?.kind, "error")
  assert.deepEqual(parseCanonical(machine.record.get(fate!.value!)!.data()), { control: "the owner failed: the model call ended with error" })
})

test("the model is asked again only once every tool call it made has settled", async () => {
  let release: () => void = () => {}
  const slow = new Promise<void>(resolve => { release = resolve })
  const machine = assemble([
    completion({ tool_calls: [toolCall("a", "web_fetch", '{"url":"https://fast.example"}'), toolCall("b", "web_fetch", '{"url":"https://slow.example"}')] }, "tool_calls"),
    completion({ content: "Both read." }),
  ], {}, url => url.includes("slow") ? slow : Promise.resolve())
  const root = openCaller(machine, textBlock("Read both pages."))
  for (let turn = 0; turn < 50; turn++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(machine.requests.length, 1, "one result is still missing, so the model waits")
  release()
  await machine.control.settled()
  assert.equal(machine.requests.length, 2)
  const results = (machine.requests[1]!["messages"] as Array<{ role: string; tool_call_id?: string }>).filter(message => message.role === "tool").map(message => message.tool_call_id)
  assert.deepEqual(results.sort(), ["a", "b"])
  assert.equal(root.fate()?.kind, "result")
})

test("a message that arrives while the model answers follows the answer and the results it asked for", async () => {
  let answer: (reply: Json) => void = () => {}
  const machine = assemble([
    () => new Promise<Json>(resolve => { answer = resolve }),
    completion({ content: "Done, and noted." }),
  ])
  const hi = textBlock("Read the page.")
  const session = machine.control.open({ owner: machine.routine.contract.address, argument: hi.address, grant: new Grant(machine.owner.wants), budget: new Budget({}), blocks: [...machine.registry.blocks(), hi] })
  for (let turn = 0; turn < 50 && machine.requests.length === 0; turn++) await new Promise(resolve => setImmediate(resolve))
  const also = textBlock("Also check the date.")
  machine.control.deliver(session, also.address, "chat", [also])
  answer(completion({ tool_calls: [toolCall("c1", "web_fetch", '{"url":"https://example.com"}')] }, "tool_calls"))
  await machine.control.settled()
  assert.deepEqual((machine.requests[1]!["messages"] as Array<{ role: string }>).map(message => message.role), ["system", "user", "assistant", "tool", "user"])
  assert.equal((machine.requests[1]!["messages"] as Array<{ content: string }>).at(-1)!.content, "Also check the date.")
})
