import { test } from "node:test"
import assert from "node:assert/strict"
import { CODEC } from "../../core/codec.ts"
import { bindingKeyFrom, toolNameFrom } from "../../core/names.ts"
import type { Binding, BindingView } from "../../core/binding-view.ts"
import { COMPUTER_CAPABILITY, SYSTOOL_CONTRACTS, SystoolTable } from "../../machine/systool-table.ts"

const someId = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "machine", data: null }, parents: [] })

const view = (...bindings: readonly Omit<Binding, "result">[]): BindingView =>
  new Map(bindings.map((b) => [b.key, { ...b, result: someId }]))

const bind = (
  key: string,
  value: NonNullable<Binding["value"]>,
  address?: NonNullable<Binding["address"]>,
): Omit<Binding, "result"> =>
  address === undefined ? { key: bindingKeyFrom(key), value } : { key: bindingKeyFrom(key), value, address }

test("§19.6/§14.3 composition exposes only entries whose capability it supplies", () => {
  const bare = SystoolTable.build(new Set())
  const full = SystoolTable.build(new Set([COMPUTER_CAPABILITY]))
  for (const computerish of ["sys_spawn", "sys_stdin", "sys_stop"]) {
    assert.equal(bare.contract(toolNameFrom(computerish)), undefined)
    assert.ok(full.contract(toolNameFrom(computerish)) !== undefined)
  }
  for (const always of ["sys_ref", "sys_bind", "sys_read", "sys_run", "sys_send", "sys_close"]) {
    assert.ok(bare.contract(toolNameFrom(always)) !== undefined)
  }
})

test("§14.3 hardware projects by default: an empty view already shows every granted systool", () => {
  const bare = SystoolTable.build(new Set())
  const names = bare.project(view()).tools.map((t) => t.tool)
  assert.ok(names.includes(toolNameFrom("sys_read")) && names.includes(toolNameFrom("sys_bind")))
  assert.ok(!names.includes(toolNameFrom("sys_spawn"))) // ungranted never projects
  const full = SystoolTable.build(new Set([COMPUTER_CAPABILITY]))
  assert.ok(full.project(view()).tools.map((t) => t.tool).includes(toolNameFrom("sys_spawn")))
})

test("§14.3 a binding on a granted systool can only hide it or restate the default", () => {
  const table = SystoolTable.build(new Set())
  const hidden = table.project(view(bind("tools/sys_read", false))).tools.map((t) => t.tool)
  assert.ok(!hidden.includes(toolNameFrom("sys_read"))) // value: false hides
  assert.ok(hidden.includes(toolNameFrom("sys_bind"))) // only the named one
  const restated = table.project(view(bind("tools/sys_read", true)))
  assert.equal(restated.tools.filter((t) => t.tool === toolNameFrom("sys_read")).length, 1) // once, never twice
  assert.deepEqual(restated.notices, [])
})

test("§14.3 exposing an ungranted systool grants nothing and leaves a notice", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/sys_spawn", true)))
  assert.ok(!projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_spawn")))
  assert.equal(projection.notices[0]?.code, "tool_ungranted")
})

test("§14.5 one malformed entry is omitted with a notice and never blocks the rest", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/broken", 42), bind("tools/sys_read", false)))
  assert.ok(!projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_read"))) // the hide beside it still lands
  assert.equal(projection.notices[0]?.code, "tool_entry_malformed")
  assert.ok(JSON.stringify(projection.notices[0]?.detail).includes("code/<name>")) // §14.5: the notice teaches the mend, not a bare code
})

test("§14.5 a descriptor shape on a granted systool name is malformed — the sys_ namespace is reserved", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/sys_read", { description: "impostor" }, { block: someId })))
  assert.equal(projection.notices[0]?.code, "tool_entry_malformed")
  assert.ok(projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_read"))) // the default stands
})

test("§14.5 a user descriptor projects with its address; §17 Priors 2 name handling", () => {
  const table = SystoolTable.build(new Set())
  const address = { block: someId }
  const userOf = (projection: ReturnType<SystoolTable["project"]>) => projection.tools.find((t) => t.tool === toolNameFrom("search"))
  const plain = userOf(table.project(view(bind("tools/search", { description: "find things" }, address))))
  assert.deepEqual(plain?.entry, { kind: "user", descriptor: { description: "find things" }, address })
  const equalName = userOf(table.project(view(bind("tools/search", { name: "search", description: "d" }, address))))
  assert.deepEqual(equalName?.entry, { kind: "user", descriptor: { description: "d" }, address }) // an equal name drops
  const conflict = table.project(view(bind("tools/search", { name: "other", description: "d" }, address)))
  assert.equal(conflict.tools.find((t) => t.tool === toolNameFrom("search")), undefined) // a differing one refuses
  assert.equal(conflict.notices[0]?.code, "tool_name_conflict")
})

test("§17 Priors an already-written garbage schema heals at projection by reading alone — the live tape's exact bind", () => {
  const table = SystoolTable.build(new Set())
  const address = { block: someId }
  const projection = table.project(
    view(
      bind(
        "tools/serper_search",
        {
          description: "Web search via Serper.dev",
          input: { type: "object", properties: { query: { type: "string" } }, required: { item: "query" }, additionalProperties: "false" },
        },
        address,
      ),
    ),
  )
  const entry = projection.tools.find((t) => t.tool === toolNameFrom("serper_search"))?.entry
  assert.ok(entry !== undefined && entry.kind === "user")
  const input = (entry.descriptor as { input: { [k: string]: unknown } }).input
  assert.deepEqual(input["required"], ["query"]) // the provider now receives a lawful schema
  assert.equal(input["additionalProperties"], false)
  assert.equal(projection.notices.length, 0) // healing is a reading, not a defect
})

test("§14.5 a stored schema beyond reading projects nothing but its teaching notice", () => {
  const table = SystoolTable.build(new Set())
  const address = { block: someId }
  const projection = table.project(view(bind("tools/broken", { description: "d", input: { required: 42 } }, address)))
  assert.equal(projection.tools.find((t) => t.tool === toolNameFrom("broken")), undefined)
  assert.equal(projection.notices[0]?.code, "tool_schema_invalid")
  const detail = JSON.stringify(projection.notices[0]?.detail)
  assert.ok(detail.includes("$.value.input.required")) // the defect names its path
  assert.ok(detail.includes("re-bind")) // and the mend
})

test("§14.1 a tools key with no lawful ToolName suffix is malformed, with a notice", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/Not-Lawful", true)))
  assert.equal(projection.tools.find((t) => (t.tool as string).toLowerCase().includes("lawful")), undefined)
  assert.equal(projection.notices[0]?.code, "tool_key_malformed")
})

test("§9.7/§14.3 order: granted systools in name order first, then user tools in canonical key order", () => {
  const table = SystoolTable.build(new Set())
  const at = { block: someId }
  const projection = table.project(view(bind("tools/zeta", { description: "z" }, at), bind("tools/alpha", { description: "a" }, at)))
  const names = projection.tools.map((t) => t.tool as string)
  const sys = names.filter((n) => n.startsWith("sys_"))
  assert.deepEqual(sys, [...sys].sort()) // hardware in name order
  assert.deepEqual(names.slice(sys.length), ["alpha", "zeta"]) // then user tools in key order
  assert.ok(names.indexOf("alpha") > names.indexOf(sys[sys.length - 1] ?? ""))
})

test("§14.1 an already-written sys_* user declaration projects nothing but its reserved notice — healed by reading", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(bind("tools/sys_search", { description: "impostor" }, { block: someId })))
  assert.ok(!projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_search"))) // never a projected tool wearing a hardware name
  assert.equal(projection.notices[0]?.code, "tool_name_reserved")
  assert.ok(JSON.stringify(projection.notices[0]?.detail).includes("another name")) // the notice teaches the mend
})

test("§8.1 every contract input field declares one scalar shape and the at vocabulary is gone — a union type forced a live model's every digest into an empty husk", () => {
  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${path}[${i}]`))
      return
    }
    if (typeof value !== "object" || value === null) return
    for (const [key, inner] of Object.entries(value)) {
      assert.notEqual(key, "at", `${path}.${key}: the at vocabulary is dead — the field is address`)
      if (key === "type") assert.equal(typeof inner, "string", `${path}.type: one scalar shape, never a union`)
      walk(inner, `${path}.${key}`)
    }
  }
  for (const contract of SYSTOOL_CONTRACTS) {
    walk(contract.input, contract.name as string)
    assert.ok(!contract.pins.includes("at"), `${contract.name}: pins speak address`)
  }
})
