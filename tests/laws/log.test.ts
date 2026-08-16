import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import { headNameFrom } from "../../core/names.ts"
import type { Model, ModelEvent } from "../../ports/model.ts"
import { secret, SILENT } from "../../ports/log.ts"
import { LogHub } from "../../adapters/log/console-hub.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"

const capture = (config: Readonly<{ levels?: string; format?: "text" | "json"; redact?: (line: string) => string }> = {}) => {
  const lines: string[] = []
  const hub = new LogHub({
    ...config,
    sink: (line) => lines.push(line),
    clock: () => "T",
  })
  return { hub, lines }
}

test("§18.2 the level gate comes first — a disabled thunk is never called and costs nothing", () => {
  const { hub, lines } = capture({ levels: "info" })
  const log = hub.channel("machine.step")
  let built = 0
  log.debug("hidden", () => {
    built += 1
    return { heavy: "work" }
  })
  assert.equal(built, 0)
  assert.equal(lines.length, 0)
  assert.equal(log.enabled("debug"), false)
  assert.equal(log.enabled("info"), true)
})

test("§18.2 a log call never throws — a broken sink loses the line, never the work", () => {
  const hub = new LogHub({
    sink: () => {
      throw new Error("sink is broken")
    },
    clock: () => "T",
  })
  const log = hub.channel("berry")
  log.info("survives")
})

test("§18.2 records normalize at construction: credentials mask, secrets stay unloggable, errors shape, cycles cut", () => {
  const { hub, lines } = capture({ format: "json" })
  const log = hub.channel("berry")
  const cyclic: { [k: string]: unknown } = { name: "loop" }
  cyclic["self"] = cyclic
  log.info("shaped", {
    apiKey: "sk-live-123",
    token: secret("raw-token"),
    sessionToken: "tok-9",
    failure: new Error("went wrong"),
    cyclic,
    // A key NAMES a credential only when its LAST word is one — a
    // substring mask once turned every vendor usage line into "•••"
    // (promptTokenCount) and treated monkeys as keys.
    promptTokenCount: "142",
    usage: { totalTokenCount: "512", promptTokensDetails: [{ modality: "AUDIO" }] },
    monkeys: "many",
  })
  const record = JSON.parse(lines[0] ?? "{}") as { [k: string]: JsonValue }
  assert.equal(record["apiKey"], "•••")
  assert.equal(record["token"], "•••")
  assert.equal(record["sessionToken"], "•••")
  assert.equal(record["promptTokenCount"], "142", "a token COUNT is no credential — the reader keeps the vendor's usage")
  assert.deepEqual(record["usage"], { totalTokenCount: "512", promptTokensDetails: [{ modality: "AUDIO" }] })
  assert.equal(record["monkeys"], "many")
  assert.deepEqual(record["failure"], { name: "Error", message: "went wrong" })
  assert.deepEqual(record["cyclic"], { name: "loop", self: "[cycle]" })
  assert.ok(!(lines[0] ?? "").includes("sk-live-123") && !(lines[0] ?? "").includes("raw-token"))
})

test("§18.4 LOG dials levels and a prefix lifts everything under it; levels fix at construction", () => {
  const { hub } = capture({ levels: "info,model.openrouter=trace,machine=debug" })
  assert.equal(hub.channel("model.openrouter").enabled("trace"), true)
  assert.equal(hub.channel("model.other").enabled("trace"), false)
  assert.equal(hub.channel("machine.step").enabled("debug"), true) // machine= lifts machine.step
  assert.equal(hub.channel("machine.step").enabled("trace"), false)
  assert.equal(hub.channel("server.http").enabled("debug"), false)
})

test("§18.4 LOG_FORMAT=json renders the same records as NDJSON", () => {
  const { hub, lines } = capture({ format: "json" })
  hub.channel("server.http").info("request", { method: "GET", status: 200 })
  const record = JSON.parse(lines[0] ?? "{}") as { [k: string]: JsonValue }
  assert.equal(record["level"], "info")
  assert.equal(record["channel"], "server.http")
  assert.equal(record["message"], "request")
  assert.equal(record["method"], "GET")
  assert.equal(record["status"], 200)
})

test("§18.2 every rendered line passes the composition redactor — the one door a live key could reach a terminal", () => {
  const { hub, lines } = capture({ redact: (line) => line.split("sk-live-123").join("•••") })
  hub.channel("berry").info("boot", { note: "using sk-live-123 today" })
  assert.ok((lines[0] ?? "").includes("•••"))
  assert.ok(!(lines[0] ?? "").includes("sk-live-123"))
})

test("§18.1 an unwired part says nothing — the silent channel refuses every level", () => {
  assert.equal(SILENT.enabled("error"), false)
  SILENT.error("nothing", { field: 1 }) // and never throws
})

test("§18.3/§18.5 the record speaks once at machine.step — a settlement renders one accountable line", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const main = headNameFrom("main")
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const input = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "hello" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root, input], headChanges: [Head.create(main, root.id, [input.id])] })

  const { hub, lines } = capture({ levels: "debug", format: "json" })
  const model: Model = {
    generate(): AsyncIterable<ModelEvent> {
      return (async function* () {
        yield { kind: "text", delta: "hi" } as ModelEvent
        yield { kind: "end", carry: null, usage: null } as ModelEvent
      })()
    },
  }
  const step = new Step({
    records,
    blobs,
    model,
    config: { model: { provider: "fake", model: "fake-1" } },
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    log: hub.channel("machine.step"),
  })
  await step.run(main)
  const settled = lines.map((l) => JSON.parse(l) as { [k: string]: JsonValue }).filter((r) => r["message"] === "settled")
  assert.equal(settled.length, 1)
  assert.equal(settled[0]?.["channel"], "machine.step")
  assert.equal(settled[0]?.["head"], main)
  // `inputs` counts the queued inputs the pass consumed — the honest
  // name (a field once called "landed" read as landed blocks and sent
  // a log reader hunting for lost words on continuation passes).
  assert.equal(settled[0]?.["inputs"], 1)
})
