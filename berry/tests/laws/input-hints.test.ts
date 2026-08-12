import { test } from "node:test"
import assert from "node:assert/strict"
import { pointedInputFault, readDeclaredInput } from "../../machine/input-hints.ts"

const schema = {
  type: "object",
  properties: {
    q: { type: "string", description: "the search query" },
    n: { type: "integer", description: "result count" },
    target: { type: ["string", "object"], description: "a target" },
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
  assert.equal(pointedInputFault("web_search", { q: "x", target: "code/y" }, schema), undefined)
  assert.equal(pointedInputFault("web_search", { q: "x", target: { block: "sha256:0" } }, schema), undefined)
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

test("§17 Priors 2 a lone value in a declared-array position reads as the one-element list; what no item reading admits refuses pointedly", () => {
  // The live tape's exact shape: edit_file's one edit sent as a bare
  // object — the natural one-edit prior.
  const editSchema = {
    type: "object",
    properties: {
      file: { type: "string" },
      edits: { type: "array", items: { type: "object" }, description: "replacements" },
    },
    required: ["file", "edits"],
  }
  const lone = { file: "a.md", edits: { old: "x", new: "y" } }
  const healed = readDeclaredInput(lone, editSchema)
  assert.deepEqual(healed, { file: "a.md", edits: [{ old: "x", new: "y" }] })
  assert.equal(pointedInputFault("edit_file", healed, editSchema), undefined)
  // a lone string where an array of strings is declared wraps the same way
  assert.deepEqual(
    readDeclaredInput({ tags: "one" }, { properties: { tags: { type: "array", items: { type: "string" } } } }),
    { tags: ["one"] },
  )
  // an undeclared items type stays charitable — the wrap is still the reading
  assert.deepEqual(readDeclaredInput({ xs: 3 }, { properties: { xs: { type: "array" } } }), { xs: [3] })
  // a value that is no lawful item passes through for the pointed fault
  assert.deepEqual(readDeclaredInput(lone, { properties: { edits: { type: "array", items: { type: "string" } } } }), lone)
  // null is absence, never an element
  assert.deepEqual(readDeclaredInput({ edits: null }, editSchema), { edits: null })
  // a value already lawful under a union member stays as sent
  assert.deepEqual(
    readDeclaredInput({ t: "s" }, { properties: { t: { type: ["string", "array"] } } }),
    { t: "s" },
  )
  // an array stays an array — the reading never re-wraps
  assert.deepEqual(readDeclaredInput({ edits: [{ old: "x" }] }, editSchema), { edits: [{ old: "x" }] })
})
