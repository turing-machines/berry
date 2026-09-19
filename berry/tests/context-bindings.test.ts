import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { ContextBindings } from "../composition/context-bindings.ts"

test("boot validates deferred descriptor tool addresses, without silently rebinding equal names", () => {
  const memory = volatileMemory()
  const definition = { name: "probe", description: "Original contract", parameters: { type: "object" } }
  const sources = new Map(parseSourceBlock("---\nmodel:\n  class: generation\nname: root\ndescription: Root\n---\n[[guide]]\n---\nmodel:\n  class: generation\nname: guide\ndescription: Guide\ntools: [probe]\n---\nUse the attached probe.", "fixture").map(value => [value.name, value]))
  const root = link(memory, compileSource(sources, "root", new Map([["probe", definition]])))
  assert.doesNotThrow(() => new ContextBindings(memory, [definition]).validate(root))
  assert.throws(() => new ContextBindings(memory, [{ ...definition, description: "Changed contract" }]).validate(root), /Machine context requires unavailable tool definitions: probe/)
  assert.throws(() => new ContextBindings(memory, []).validate(root), /runtime with matching tool contracts/)
  assert.doesNotThrow(() => new ContextBindings(memory, [definition]).validate(root), "refusal leaves the original context usable with its matching runtime")
})
