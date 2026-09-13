import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { ProgramBindings } from "../composition/program-bindings.ts"

test("boot validates deferred descriptor tool addresses, without silently rebinding equal names", () => {
  const memory = volatileMemory()
  const definition = { name: "probe", description: "Original contract", parameters: { type: "object" } }
  const sources = new Map(parseSourceBlock("---\nname: root\ndescription: Root\n---\n[[guide]]\n---\nname: guide\ndescription: Guide\ntools: [probe]\n---\nUse the attached probe.", "fixture").map(value => [value.name, value]))
  const root = link(memory, compileSource(sources, "root", new Map([["probe", definition]])))
  assert.doesNotThrow(() => new ProgramBindings(memory, [definition]).validate(root))
  assert.throws(() => new ProgramBindings(memory, [{ ...definition, description: "Changed contract" }]).validate(root), /Saved machine requires unavailable tool definitions: probe/)
  assert.throws(() => new ProgramBindings(memory, []).validate(root), /fresh development machine/)
  assert.doesNotThrow(() => new ProgramBindings(memory, [definition]).validate(root), "refusal leaves the original program usable with its matching runtime")
})
