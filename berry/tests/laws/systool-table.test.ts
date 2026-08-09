import { test } from "node:test"
import assert from "node:assert/strict"
import { CODEC } from "../../core/codec.ts"
import { bindingKeyFrom, toolNameFrom } from "../../core/names.ts"
import type { Binding, BindingView } from "../../core/binding-view.ts"
import { COMPUTER_CAPABILITY, SystoolTable } from "../../machine/systool-table.ts"

const someId = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "machine", data: null }, parents: [] })

const view = (...bindings: readonly Omit<Binding, "result">[]): BindingView =>
  new Map(bindings.map((b) => [b.key, { ...b, result: someId }]))

const bind = (
  key: string,
  value: NonNullable<Binding["value"]>,
  at?: NonNullable<Binding["at"]>,
): Omit<Binding, "result"> =>
  at === undefined ? { key: bindingKeyFrom(key), value } : { key: bindingKeyFrom(key), value, at }

test("§19.6/§14.3 composition exposes only entries whose capability it supplies", () => {
  const bare = SystoolTable.build(new Set())
  const full = SystoolTable.build(new Set([COMPUTER_CAPABILITY]))
  for (const computerish of ["sys_exec", "sys_stdin", "sys_stop"]) {
    assert.equal(bare.contract(toolNameFrom(computerish)), undefined)
    assert.ok(full.contract(toolNameFrom(computerish)) !== undefined)
  }
  for (const always of ["sys_ref", "sys_bind", "sys_read", "sys_run", "sys_send", "sys_close"]) {
    assert.ok(bare.contract(toolNameFrom(always)) !== undefined)
  }
})

test("§14.3 the projected table is exactly granted ∩ bound", () => {
  const table = SystoolTable.build(new Set())
  assert.deepEqual(table.project(view()).tools, []) // unbound: granted yet unprojected
  const exposed = table.project(view(bind("tools/sys_read", true)))
  assert.equal(exposed.tools.length, 1)
  assert.equal(exposed.tools[0]?.tool, "sys_read")
  assert.equal(exposed.tools[0]?.entry.kind, "sys")
})

test("§14.3 exposing an ungranted systool grants nothing and leaves a notice", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/sys_exec", true)))
  assert.deepEqual(projection.tools, [])
  assert.equal(projection.notices[0]?.code, "tool_ungranted")
})

test("§14.5 one malformed entry is omitted with a notice and never blocks the rest", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/broken", 42), bind("tools/sys_read", true)))
  assert.deepEqual(projection.tools.map((t) => t.tool), ["sys_read"])
  assert.equal(projection.notices[0]?.code, "tool_entry_malformed")
})

test("§14.5 a user descriptor projects with its address; §17 Priors 2 name handling", () => {
  const table = SystoolTable.build(new Set())
  const at = { block: someId }
  const plain = table.project(view(bind("tools/search", { description: "find things" }, at)))
  assert.deepEqual(plain.tools[0]?.entry, { kind: "user", descriptor: { description: "find things" }, at })
  const equalName = table.project(view(bind("tools/search", { name: "search", description: "d" }, at)))
  assert.deepEqual(equalName.tools[0]?.entry, { kind: "user", descriptor: { description: "d" }, at }) // an equal name drops
  const conflict = table.project(view(bind("tools/search", { name: "other", description: "d" }, at)))
  assert.deepEqual(conflict.tools, []) // a differing one refuses
  assert.equal(conflict.notices[0]?.code, "tool_name_conflict")
})

test("§14.1 a tools key with no lawful ToolName suffix is malformed, with a notice", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/Not-Lawful", true)))
  assert.deepEqual(projection.tools, [])
  assert.equal(projection.notices[0]?.code, "tool_key_malformed")
})

test("§9.7 projection follows canonical key byte order", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/sys_ref", true), bind("tools/sys_bind", true)))
  assert.deepEqual(projection.tools.map((t) => t.tool), ["sys_bind", "sys_ref"])
})
