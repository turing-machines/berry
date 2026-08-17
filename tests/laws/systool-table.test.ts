import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { CODEC } from "../../core/codec.ts"
import type { BlockId } from "../../core/codec.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import { storeKeyFrom, toolNameFrom } from "../../core/names.ts"
import type { StoreView } from "../../core/store.ts"
import { COMPUTER_CAPABILITY, SYSTOOL_CONTRACTS, SystoolTable } from "../../machine/systool-table.ts"

const someId = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "machine", data: null }, parents: [] })

const provenance = { kind: "machine", data: null }
const blocks = new Map<string, Block>()
const read = (id: BlockId): Block | undefined => blocks.get(id as string)

/** An entry's block, as the write door would mint it (§8.2): one text
 * part for a string, one json part otherwise. */
const mint = (value: JsonValue): Block => {
  const block = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [typeof value === "string" ? { kind: "text", text: value } : { kind: "json", value }] },
    provenance,
    parents: [],
  })
  blocks.set(block.id as string, block)
  return block
}

/** A canonical descriptor block: `body` names the implementation. */
const desc = (fields: Readonly<{ [k: string]: JsonValue }>): Block => mint({ body: someId as string, ...fields })

const view = (...entries: readonly (readonly [string, Block])[]): StoreView =>
  new Map(entries.map(([key, block]) => [storeKeyFrom(key), { key: storeKeyFrom(key), block: block.id, result: someId }]))

test("§19.6/§14.3 composition exposes only entries whose capability it supplies", () => {
  const bare = SystoolTable.build(new Set())
  const full = SystoolTable.build(new Set([COMPUTER_CAPABILITY]))
  for (const computerish of ["sys_spawn", "sys_stdin", "sys_stop"]) {
    assert.equal(bare.contract(toolNameFrom(computerish)), undefined)
    assert.ok(full.contract(toolNameFrom(computerish)) !== undefined)
  }
  for (const always of ["sys_store", "sys_store", "sys_load", "sys_run", "sys_send", "sys_close"]) {
    assert.ok(bare.contract(toolNameFrom(always)) !== undefined)
  }
})

test("§9.1 the class list is taught where the model looks and DERIVES from the one classifier — a hand-restated list once taught four classes while the machine recognized five", async () => {
  const { SYS_STORE_CONTRACT } = await import("../../core/contracts.ts")
  const { SYSTEM_KEY_SPELLINGS, classifyKey } = await import("../../core/store.ts")
  const { storeKeyFrom } = await import("../../core/names.ts")
  for (const spelling of SYSTEM_KEY_SPELLINGS) {
    assert.ok(SYS_STORE_CONTRACT.description.includes(spelling), `the sys_store teaching names ${spelling}`)
    // Every spelling classifies as a SYSTEM class — a free key in the
    // taught list would teach configuration where none exists.
    const representative = storeKeyFrom(spelling.replace("*", "x"))
    assert.notEqual(classifyKey(representative).kind, "free", `${spelling} is a recognized class`)
  }
  assert.ok(SYSTEM_KEY_SPELLINGS.includes("table/held"), "the fifth class stands in the taught list — its absence was the drift")
})

test("§14.3 hardware projects by default: an empty view already shows every granted systool", () => {
  const bare = SystoolTable.build(new Set())
  const names = bare.project(view(), read).tools.map((t) => t.tool)
  assert.ok(names.includes(toolNameFrom("sys_load")) && names.includes(toolNameFrom("sys_store")))
  assert.ok(!names.includes(toolNameFrom("sys_spawn"))) // ungranted never projects
  const full = SystoolTable.build(new Set([COMPUTER_CAPABILITY]))
  assert.ok(full.project(view(), read).tools.map((t) => t.tool).includes(toolNameFrom("sys_spawn")))
})

test("§14.3 a dial block on a granted systool can only hide it or restate the default", () => {
  const table = SystoolTable.build(new Set())
  const hidden = table.project(view(["tools/sys_load", mint(false)]), read).tools.map((t) => t.tool)
  assert.ok(!hidden.includes(toolNameFrom("sys_load"))) // false hides
  assert.ok(hidden.includes(toolNameFrom("sys_store"))) // only the named one
  const restated = table.project(view(["tools/sys_load", mint(true)]), read)
  assert.equal(restated.tools.filter((t) => t.tool === toolNameFrom("sys_load")).length, 1) // once, never twice
  assert.deepEqual(restated.notices, [])
})

test("§14.3 exposing an ungranted systool grants nothing and leaves a notice", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(["tools/sys_spawn", mint(true)]), read)
  assert.ok(!projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_spawn")))
  assert.equal(projection.notices[0]?.code, "tool_ungranted")
})

test("§14.5 one malformed entry is omitted with a notice and never blocks the rest", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(["tools/broken", mint(42)], ["tools/sys_load", mint(false)]), read)
  assert.ok(!projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_load"))) // the hide beside it still lands
  assert.equal(projection.notices[0]?.code, "tool_entry_malformed")
  assert.ok(JSON.stringify(projection.notices[0]?.detail).includes("descriptor")) // §14.5: the notice teaches the hint, not a bare code
})

test("§14.5 a descriptor shape on a granted systool name is malformed — the sys_ namespace is reserved", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(["tools/sys_load", desc({ description: "impostor" })]), read)
  assert.equal(projection.notices[0]?.code, "tool_entry_malformed")
  assert.ok(projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_load"))) // the default stands
})

test("§14.5 a user tool projects from its canonical descriptor block, the body as its implementation pin", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(["tools/search", desc({ description: "find things" })]), read)
  const entry = projection.tools.find((t) => t.tool === toolNameFrom("search"))?.entry
  assert.ok(entry !== undefined && entry.kind === "user")
  assert.equal(entry.block, someId) // dispatch consumes the body pin
  assert.equal((entry.descriptor as { description?: string }).description, "find things")
  assert.deepEqual(projection.notices, [])
})

test("§17 Priors an already-written garbage schema heals at projection by reading alone — the live tape's exact record", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(
    view([
      "tools/serper_search",
      desc({
        description: "Web search via Serper.dev",
        input: { type: "object", properties: { query: { type: "string" } }, required: { item: "query" }, additionalProperties: "false" },
      }),
    ]),
    read,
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
  const projection = table.project(view(["tools/broken", desc({ description: "d", input: { required: 42 } })]), read)
  assert.equal(projection.tools.find((t) => t.tool === toolNameFrom("broken")), undefined)
  assert.equal(projection.notices[0]?.code, "tool_schema_invalid")
  const detail = JSON.stringify(projection.notices[0]?.detail)
  assert.ok(detail.includes("$.value.input.required")) // the defect names its path
  assert.ok(detail.includes("re-store")) // and the hint
})

test("§14.1 a tools key with no lawful ToolName suffix is malformed, with a notice", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(["tools/Not-Lawful", mint(true)]), read)
  assert.equal(projection.tools.find((t) => (t.tool as string).toLowerCase().includes("lawful")), undefined)
  assert.equal(projection.notices[0]?.code, "tool_key_malformed")
})

test("§9.3/§14.3 order: granted systools in name order first, then user tools in canonical key order", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(["tools/zeta", desc({ description: "z" })], ["tools/alpha", desc({ description: "a" })]), read)
  const names = projection.tools.map((t) => t.tool as string)
  const sys = names.filter((n) => n.startsWith("sys_"))
  assert.deepEqual(sys, [...sys].sort()) // hardware in name order
  assert.deepEqual(names.slice(sys.length), ["alpha", "zeta"]) // then user tools in key order
  assert.ok(names.indexOf("alpha") > names.indexOf(sys[sys.length - 1] ?? ""))
})

test("§14.1 an already-written sys_* user declaration projects nothing but its reserved notice — healed by reading", () => {
  const table = SystoolTable.build(new Set())
  const projection = table.project(view(["tools/sys_search", desc({ description: "impostor" })]), read)
  assert.ok(!projection.tools.map((t) => t.tool).includes(toolNameFrom("sys_search"))) // never a projected tool wearing a hardware name
  assert.equal(projection.notices[0]?.code, "tool_name_reserved")
  assert.ok(JSON.stringify(projection.notices[0]?.detail).includes("another name")) // the notice teaches the hint
})

test("§8.1 every contract input field declares one scalar shape and the at vocabulary is gone — a union type forced a live model's every digest into an empty husk", () => {
  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${path}[${i}]`))
      return
    }
    if (typeof value !== "object" || value === null) return
    for (const [key, inner] of Object.entries(value)) {
      assert.notEqual(key, "at", `${path}.${key}: the at vocabulary is dead`)
      if (key === "type") assert.equal(typeof inner, "string", `${path}.type: one scalar shape, never a union`)
      walk(inner, `${path}.${key}`)
    }
  }
  for (const contract of SYSTOOL_CONTRACTS) {
    walk(contract.input, contract.name as string)
    assert.ok(!contract.pins.includes("at"), `${contract.name}: pins speak block`)
  }
})

test("§9.1/§14.3 a malformed held table is a NOTICE, never a silently different table — the default stands whole", () => {
  const table = SystoolTable.build(new Set([COMPUTER_CAPABILITY]))
  const whole = table.project(view(), read).tools.map((t) => t.tool as string)
  const projection = table.project(view(["table/held", mint({ not: "a list" })]), read)
  assert.deepEqual(
    projection.tools.map((t) => t.tool as string),
    whole,
    "the granted-minus-hidden default stands whole beside the malformed list",
  )
  const notice = projection.notices.find((n) => n.code === "table_held_malformed")
  assert.ok(notice !== undefined, "the malformation is stated where the model looks")
  assert.ok(JSON.stringify(notice.detail).includes("table/held"), "the notice names the key and the hint")
})
