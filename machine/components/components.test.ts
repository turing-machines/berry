import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../../adapters/stores/memory.ts"
import type { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes, parseCanonical, type Json } from "../history/canonical.ts"
import { History } from "../history/history.ts"
import { Budget } from "../control/budget.ts"
import { Control } from "../control/control.ts"
import { decodeEvent, type Event, type Result } from "../control/events.ts"
import { Permissions } from "../control/permissions.ts"
import type { Clock, Executor, TurnInput } from "../control/ports.ts"
import { sessionHead } from "../control/sessions.ts"
import { Tool, readText, textBlock } from "./tool.ts"
import { Registry } from "./registry.ts"
import { mismatches, schemaProblem } from "./schema.ts"

const json = (value: Json, edges: Address[] = []): Block => new Block(canonicalBytes(value), edges)

/** No test here sets a deadline, so time never moves; a wake runs on the next turn of the event loop. */
const clock: Clock = { now: () => 0, after: (_, wake) => { const handle = setImmediate(wake); return () => clearImmediate(handle) } }

const FETCH_INPUT: Json = { type: "object", required: ["url"], properties: { url: { type: "string", pattern: "^https?://" } }, additionalProperties: false }

test("a schema outside the supported part of JSON Schema is refused when it is declared", () => {
  assert.equal(schemaProblem(FETCH_INPUT), undefined)
  assert.equal(schemaProblem({ anyOf: [{ type: "string" }, { type: "null" }], description: "text or nothing", format: "uri" }), undefined)
  assert.match(schemaProblem({ $ref: "#/$defs/x" })!, /\$ref is not supported/)
  assert.match(schemaProblem({ type: "text" })!, /unknown type/)
  assert.match(schemaProblem({ properties: { a: { minLength: -1 } } })!, /#\/properties\/a\/minLength/)
  assert.match(schemaProblem({ pattern: "(" })!, /not a valid expression/)
  assert.match(schemaProblem({ required: ["a", "a"] })!, /distinct/)
})

test("a mismatch names the path of every wrong value", () => {
  const schema: Json = {
    type: "object",
    required: ["name", "tags"],
    properties: {
      name: { type: "string", minLength: 2 },
      tags: { type: "array", items: { enum: ["a", "b"] }, uniqueItems: true },
      count: { type: "integer", minimum: 0 },
      weight: { type: "number", multipleOf: 0.1 },
      mode: { oneOf: [{ const: "x" }, { const: "y" }] },
    },
    additionalProperties: false,
  }
  assert.deepEqual(mismatches(schema, { name: "ok", tags: ["a"], count: 3, weight: 0.3, mode: "x" }), [])
  assert.deepEqual(mismatches(schema, { name: "🍓", tags: ["a", "c", "a"], count: 1.5, extra: true }), [
    "/name: shorter than 2 characters",
    "/tags: items repeat",
    "/tags/1: expected one of [\"a\",\"b\"]",
    "/count: expected integer, found number",
    "/extra: no value is allowed here",
  ])
  assert.deepEqual(mismatches(schema, []), ["/: expected object, found array"])
  assert.deepEqual(mismatches({ type: "object", required: ["a/b"] }, {}), ["/: lacks required property a/b"])
  assert.deepEqual(mismatches({ properties: { "a/b": { type: "string" } } }, { "a/b": 1 }), ["/a~1b: expected string, found integer"])
})

test("a tool definition's address is the tool's identity, and it is read strictly", () => {
  const one = new Tool({ name: "web_fetch", description: "Fetch a page.", input: FETCH_INPUT })
  const two = Tool.fromJson({ input: FETCH_INPUT, description: "Fetch a page.", name: "web_fetch" })
  assert.ok(one.address.equals(two.address), "field order does not change identity")
  assert.ok(Tool.decode(one.block).address.equals(one.address))
  assert.ok(!new Tool({ name: "web_fetch", description: "Fetch a web page." }).address.equals(one.address), "any change is a new tool")
  assert.throws(() => Tool.fromJson({ name: "x", description: "y", effect: "read" }), /unknown field effect/)
  assert.throws(() => new Tool({ name: "has space", description: "y" }), /letters, digits/)
  assert.throws(() => new Tool({ name: "x", description: " " }), /no description/)
  assert.throws(() => new Tool({ name: "x", description: "y", input: { type: "object", $defs: {} } }), /input #\/\$defs is not supported/)
  assert.throws(() => Tool.decode(json({ tool: { name: "x", description: "y" }, extra: 1 })), /not a tool definition/)
})

test("an argument is JSON that matches `input`, or text when there is none", () => {
  const fetch = new Tool({ name: "web_fetch", description: "Fetch a page.", input: FETCH_INPUT })
  assert.equal(fetch.refuseArgument(json({ url: "https://example.com" })), undefined)
  assert.match(fetch.refuseArgument(json({ url: "ftp://x" }))!, /\/url: does not match/)
  assert.match(fetch.refuseArgument(textBlock("https://example.com"))!, /not canonical JSON/)
  const summarize = new Tool({ name: "summarize", description: "Summarize a text." })
  assert.equal(summarize.refuseArgument(textBlock("Some text.")), undefined)
  assert.match(summarize.refuseArgument(new Block(Uint8Array.of(0xff, 0xfe), []))!, /not text/)
  assert.equal(readText(textBlock("строка")), "строка")
})

test("admission refuses an argument the tool definition rejects, and a result that breaks `output` is an error that keeps it", async () => {
  const fetch = new Tool({ name: "web_fetch", description: "Fetch a page.", input: FETCH_INPUT, output: { type: "object", required: ["text"] } })
  let performed = 0
  const wrong = json({ html: "<p>" })
  const executor: Executor = { delivery: "at-least-once", effect: "read", perform: async () => { performed++; return { status: "completed", value: wrong.address, blocks: [wrong], usage: { request: 1 } } } }
  const asker = new Tool({ name: "asker", description: "Ask for two pages." })
  const [bad, good] = [json({}), json({ url: "https://example.com" })]
  const registry = new Registry()
  registry.add(fetch, { executor })
  registry.add(asker, {
    owner: {
      ready: () => true,
      turn: (input: TurnInput) => input.last === undefined ? { blocks: [bad, good], outgoing: [bad, good].map(argument => ({ call: fetch.address, argument: argument.address })) } : {},
    },
    wants: [],
  })
  const history = History.open(new MemoryStore())
  const control = Control.open({ history, components: registry, clock })
  const argument = textBlock("go")
  const binary = new Block(Uint8Array.of(0xff, 0xfe), [])
  assert.throws(() => control.open({ owner: asker.address, argument: binary.address, permissions: new Permissions([]), budget: new Budget({}), blocks: [...registry.blocks(), binary] }), /refuses the argument: the argument is not text/)
  const session = control.open({ owner: asker.address, argument: argument.address, permissions: new Permissions([fetch.address]), budget: new Budget({}), blocks: [...registry.blocks(), argument] })
  await control.settled()

  const events: Event[] = []
  for (let at: Address | undefined = history.head(sessionHead(session)); at !== undefined;) {
    const event = decodeEvent(history.get(at)!)
    events.push(event)
    at = event.kind === "origin" ? undefined : event.previous
  }
  const results = new Map(events.filter((event): event is Result => event.kind === "result").map(result => [result.call.slot, result]))
  const read = (address: Address | undefined): Json => parseCanonical(history.get(address!)!.data())
  assert.equal(performed, 1, "the refused argument never reaches the executor")
  assert.match(String((read(results.get(0)!.outcome.value) as { control: Json }).control), /\/: lacks required property url/)
  const refusedResult = results.get(1)!
  assert.equal(refusedResult.outcome.status, "failed")
  assert.deepEqual(read(refusedResult.outcome.value), { error: "the result does not match its schema: /: lacks required property text", result: wrong.address.toString() })
  assert.ok(history.has(wrong.address), "the refused result is kept, not lost")
  assert.deepEqual(refusedResult.usage, { request: 1 }, "usage still counts when the result is refused")
})
