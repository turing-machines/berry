import { test } from "node:test"
import assert from "node:assert/strict"
import { pointedInputFault } from "../../machine/input-hints.ts"

const schema = {
  type: "object",
  properties: {
    q: { type: "string", description: "the search query" },
    n: { type: "integer", description: "result count" },
    address: { type: ["string", "object"], description: "an address" },
  },
  required: ["q"],
}

test("§14.4 a missing required field is answered from the declaration: type and meaning, plus what DID arrive", () => {
  const fault = pointedInputFault("web_search", { n: 3 }, schema)
  assert.ok(fault !== undefined)
  assert.equal(fault.code, "tool_input_invalid")
  const detail = fault.detail as { received: string[]; missing: { [k: string]: string } }
  assert.deepEqual(detail.received, ["n"]) // the machine states what it saw
  assert.equal(detail.missing["q"], "string — the search query") // and the forgotten field's own declaration
})

test("§14.4 a mistyped declared field is named with both types; a type array matches any member", () => {
  const fault = pointedInputFault("web_search", { q: 5 }, schema)
  assert.ok(fault !== undefined)
  const detail = fault.detail as { mistyped: { [k: string]: string } }
  assert.equal(detail.mistyped["q"], "expected string, got number")
  assert.equal(pointedInputFault("web_search", { q: "x", address: "code/y" }, schema), undefined)
  assert.equal(pointedInputFault("web_search", { q: "x", address: { block: "sha256:0" } }, schema), undefined)
  assert.equal(pointedInputFault("web_search", { q: "x", n: 2 }, schema), undefined)
})

test("§14.4 charity stays total where the schema is silent: shorthand, extras and unknown types never block", () => {
  // a bare string input is shorthand the implementation reads
  assert.equal(pointedInputFault("web_search", "just the query", schema), undefined)
  // an undeclared extra field never blocks — programs may read more than they declare
  assert.equal(pointedInputFault("web_search", { q: "x", extra: true }, schema), undefined)
  // an unknown declared type name never blocks
  assert.equal(pointedInputFault("t", { f: 1 }, { properties: { f: { type: "whatever" } } }), undefined)
  // no schema, malformed schema, or non-integer number — only real defects fire
  assert.equal(pointedInputFault("t", { any: 1 }, null), undefined)
  assert.equal(pointedInputFault("t", { any: 1 }, "not a schema"), undefined)
  const notInt = pointedInputFault("t", { n: 1.5 }, { properties: { n: { type: "integer" } } })
  assert.ok(notInt !== undefined)
})
