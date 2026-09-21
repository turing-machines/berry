import { resultMessages, pendingCalls } from "../scripts/eval-value.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ResponsesModel } from "../adapters/models/responses/responses-model.ts"
import { OpenRouterModel } from "../adapters/models/openrouter/openrouter-model.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { VolatileStorage } from "../adapters/storage/volatile-storage.ts"
import { Diagnostics } from "../composition/diagnostics.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { LogConfig, Logger, StderrSink, WireDirectory, type WireRecord } from "../utils/log.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import { Memory } from "../memory/memory.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { materialize, visibleAddress } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { encodeJson } from "../utils/json.ts"
import type { Context, Model } from "../model.ts"
import { Processor, type ProcessorTrace } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { checkWorkflow } from "../scripts/workflow-check.ts"
import { World } from "../world/world.ts"
import { FOLD_WORDS } from "../processor/text.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"

const context = (request: string): Context => ({ request, system: "PRIVATE_PROMPT", messages: [], tools: [], addresses: [] })

test("overlapping sessions with the same step number retain independent generation timings", () => {
  let now = 0
  const diagnostics = new Diagnostics(Logger.silent(), () => now)
  const begin = (head: string) => diagnostics.observe({ kind: "machine.model", head, target: "target", sessid: head, request: head, turn: 1, step: 1, frameSteps: 1 })
  begin("first")
  now = 10
  begin("second")
  now = 30
  diagnostics.observe({ kind: "machine.model.failed", head: "second", sessid: "second", request: "second", step: 1, cancelled: false, reason: "the road failed" })
  now = 50
  diagnostics.observe({ kind: "machine.model.end", head: "first", step: 1, finishReason: "stop", items: 1 })
  assert.deepEqual(diagnostics.summary().timings["machine.model.failed"], { count: 1, totalMs: 20, maxMs: 20 })
  assert.deepEqual(diagnostics.summary().timings["machine.model.end"], { count: 1, totalMs: 50, maxMs: 50 })
})

test("terminal diagnostics are readable while files and pipes retain complete JSONL", () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-log-"))
  try {
    const file = join(directory, "events.jsonl")
    const lines: string[] = []
    const sink = new StderrSink(file, { isTTY: true, write: (line) => lines.push(line) })
    const address = "e0439e8346da9c1e6261d4811d4ea03c5327f47fb3884e233663effba0174e4d"
    const log = new Logger("machine", new LogConfig("debug"), sink, () => 123).with({ model: "minimax-m3" })
    log.info("machine.start", { kind: "machine.start", head: address, restored: false })
    log.warn("failure", { reason: "first line\nsecond line", frames: [address] })
    assert.match(lines[0]!, /^\d{2}:\d{2}:\d{2}\.123 INFO\s+machine.start/)
    assert.ok(lines[0]!.includes("head=e0439e8346da…"))
    assert.ok(lines[0]!.includes("model=minimax-m3"))
    assert.ok(lines[0]!.includes("restored=false"))
    assert.ok(!lines[0]!.includes("kind="))
    assert.equal(lines[1]!.split("\n").length, 2, "a multiline value cannot split terminal records")
    const stored = readFileSync(file, "utf8").trimEnd().split("\n")
    assert.equal(JSON.parse(stored[0]!).data.head, address)
    assert.equal(JSON.parse(stored[0]!).data.kind, "machine.start")
    assert.equal(JSON.parse(stored[1]!).data.reason, "first line\nsecond line")
    const piped: string[] = []
    new StderrSink(undefined, { write: (line) => piped.push(line) }).write(stored[0]!)
    assert.equal(piped[0], `${stored[0]}\n`)
    new StderrSink(file, { isTTY: true, write: () => { throw new Error("closed terminal") } }).write(stored[0]!)
    assert.equal(readFileSync(file, "utf8").trimEnd().split("\n").length, 3)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test("address rejection suggests a unique visible transcription repair without resolving it", () => {
  const correct = "fd8cb11b623ced60dbcbc21773be2a9480cac3c44261f4f9059c5f82e85c561f"
  const wrong = "fd8cb11b623ced60dbcbc21773be2a9480cac3c44261f4f905c5f82e85c561f0"
  const visible = { ...context("transcription"), addresses: [correct] }
  assert.throws(() => materialize(new Memory(new VolatileStorage()), visible, { from: `sha256:${wrong}` }, "load arguments"), (error) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /load arguments\.from names no Block of the record/, "a typo'd digest stands at no Block: the refusal says so and names the nearby reference")
    assert.ok(error.message.includes(`A nearby visible reference is sha256:${correct}`))
    assert.match(error.message, /Nothing was recorded/)
    return true
  })
  assert.equal(visibleAddress(visible, `sha256:${correct}`, "load.from").toString(), correct)
  assert.throws(() => visibleAddress(visible, `sha256:${"b".repeat(64)}`, "final content", () => false), (error: Error) => /names no Block of the record: sha256:b{64}; a digest a command printed \(sha256sum, git, a checksum\) has the shape of a reference and is none/.test(error.message) && !/compaction/.test(error.message), "a digest no Block stands at is no reference: the refusal never blames a compaction that did not happen")
  assert.throws(() => visibleAddress(visible, `sha256:${"b".repeat(64)}`, "final content", () => true), /is not visible: sha256:b{64}; it stands in the record but not in this window/, "a Block that left the window is named with its road")
  // The window's fold marker is the window's notation, never content: an argument that carries it is refused with the road.
  assert.throws(() => materialize(volatileMemory(), visible, { path: "gen.py", text: `import x\u2026 [20114 ${FOLD_WORDS} sha256:${"c".repeat(64)}]` }, "write_file arguments"), /write_file arguments carries the window's fold marker \("\[N more characters folded; the whole argument stands at sha256:\.\.\.\]"\), the window's notation for text it did not show, not text: read the referenced value and supply complete arguments following this tool's schema/)
  // The argument boundary refuses a display marker without inventing tool-specific parameters.
  assert.throws(() => materialize(volatileMemory(), visible, { command: `python3 - <<'EOF'\nimport x\u2026 [20114 ${FOLD_WORDS} sha256:${"c".repeat(64)}]` }, "exec arguments"), /exec arguments carries the window's fold marker .*not text: read the referenced value and supply complete arguments following this tool's schema/)
  assert.deepEqual(visible.addresses, [correct])
  const storage = new VolatileStorage()
  const memory = new Memory({ read: (key) => storage.read(key), write: () => { assert.fail("a rejected spelling must not append a value") } })
  // The window speaks short: a hex spelling of at least SHORT_HEX digits is a prefix that names no visible Block;
  // a longer or non-hex spelling is not a reference at all. Both carry the nearby repair and record nothing.
  for (const typo of [correct.slice(1), `${correct}a`, `g${correct.slice(1)}`]) {
    const prefix = /^[0-9a-f]{12,64}$/.test(typo)
    for (const attempt of [
      () => visibleAddress(visible, `sha256:${typo}`, "call.tool"),
      () => materialize(memory, visible, { nested: [`sha256:${typo}`] }, "store.value"),
      () => materialize(memory, visible, `sha256:${typo}`, "store.value"),
    ]) assert.throws(attempt, (error) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, prefix ? /names no visible Block, or more than one, by its prefix: sha256:/ : /is not a valid sha256: reference/)
      assert.ok(error.message.includes(`A nearby visible reference is sha256:${correct}`))
      assert.match(error.message, /Nothing was recorded/)
      return true
    })
  }
  for (const addresses of [[], [`${"a".repeat(63)}b`, `${"a".repeat(63)}c`]]) {
    for (const spelling of ["a".repeat(64), "a".repeat(63)]) assert.throws(() => visibleAddress({ ...context("ambiguous"), addresses }, `sha256:${spelling}`, "load.from"), (error) => {
      assert.ok(error instanceof Error)
      assert.ok(!error.message.includes("nearby visible reference"))
      assert.match(error.message, /Copy the exact sha256:/)
      return true
    })
  }
})

test("structured diagnostics route faults above trace and skip disabled serialization", () => {
  const lines: string[] = []
  const log = new Logger("eval", new LogConfig("warn,machine=debug,computer=info"), { write: (line) => lines.push(line) }, () => 0).with({ evaluation: "fixture" })
  const diagnostics = new Diagnostics(log, () => 5)
  diagnostics.observe({ kind: "memory.get", address: "address", outcome: "absent" })
  diagnostics.observe({ kind: "computer.files", files: 2, bytes: 11, skipped: 1, partial: false })
  diagnostics.observe({ kind: "memory.fault", address: "address", operation: "get", reason: "broken\nrecord" })
  diagnostics.observe({ kind: "processor.rejection", before: "before", after: "after", reason: "invalid generation", sessid: "session" })
  diagnostics.observe({ kind: "machine.run.begin", head: "head", maxSteps: 2 })
  diagnostics.observe({ kind: "machine.run.end", head: "head", steps: 1 })
  log.trace("hidden", () => { assert.fail("disabled data must remain unevaluated") })
  assert.equal(lines.length, 5)
  const records = lines.map((line) => JSON.parse(line))
  assert.deepEqual(records.map((record) => [record.level, record.channel]), [["info", "computer"], ["fault", "memory"], ["warn", "processor"], ["info", "machine"], ["info", "machine"]])
  assert.equal(records[0].data.files, 2, "the world at birth is an info line: the files and bytes retained")
  assert.ok(records.every((record) => record.time === "1970-01-01T00:00:00.000Z" && record.evaluation === "fixture"))
  assert.ok(lines.every((line) => !line.includes("\n")))
  assert.equal(diagnostics.summary().timings["machine.run.end"]?.count, 1)
  const broken = new Logger("broken", new LogConfig("trace"), { write: () => { throw new Error("disk full") } })
  assert.doesNotThrow(() => broken.fault("failure", { nested: "value" }))
  assert.doesNotThrow(() => broken.trace("failure", () => { throw new Error("cannot serialize") }))
})

test("throwing observers cannot change Memory, Processor errors, or Machine and World lifecycle", async () => {
  const observe = (): never => { throw new Error("observer exploded") }
  const memory = new Memory(new VolatileStorage(), observe)
  const bundle = compileSeed(new Map([["main", { name: "main", description: "main", parameters: { type: "object" }, tools: [], body: "SYSTEM" }]]), "main")
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 1_000, model: () => new ScriptedModel([ScriptedModel.say("done")]), observe })
  await assert.rejects(machine.run(2), /not started/)
  const initial = (await machine.start(bundle, memory.append(encodeJson({}), [])))
  const world = new World(machine, { maxSteps: 2, observe, fault: observe })
  await world.resume()
  assert.equal(machine.status, "terminal")
  const processor = new Processor(memory, { resultBytes: 1_000, observe })
  assert.throws(() => processor.step(processor.state(machine.head), ScriptedModel.say("invalid")), /terminal/)
  assert.ok(machine.registers.sessid.equals(initial.sessid))
  assert.equal(world.busy, false)
  await world.shutdown()
})

test("a visible argument used as call.tool yields an actionable rejection without an invocation", async () => {
  const memory = new Memory(new VolatileStorage())
  const bundle = compileSeed(new Map([["main", { name: "main", description: "main", parameters: { type: "object" }, tools: [], body: "SYSTEM" }]]), "main")
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 1_000, model: () => new ScriptedModel([]) })
  const argument = memory.append(encodeJson({ job: "audit" }), [])
  await machine.start(bundle, argument)
  const processor = new Processor(memory, { resultBytes: 1_000 })
  const rejected = processor.step(processor.state(machine.head), ScriptedModel.call("call", { tool: reference(argument), argument: {} }))
  const event = readEvent(memory, rejected)
  assert.equal(event.kind, "rejection")
  assert.match(event.kind === "rejection" ? event.reason : "", new RegExp(`call.tool is not callable: ${reference(argument)}`))
  assert.equal(processor.state(rejected).status, "ready")
  assert.ok(!processor.trace(rejected).events.some(({ event }) => event.kind === "output" || event.kind === "frame"))
})

test("provider logs correlate concurrent generations and SDK retries without recording payloads", async () => {
  for (const provider of ["openai", "openrouter"] as const) {
    const lines: string[] = []
    const attempts = new Map<string, number>()
    const log = new Logger("model", new LogConfig("trace"), { write: (line) => lines.push(line) })
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body))
      const id = body.input[0].content
      const attempt = (attempts.get(id) ?? 0) + 1
      attempts.set(id, attempt)
      if (id === "a" && attempt === 1) return new Response(JSON.stringify({ error: { message: "PRIVATE_KEY PRIVATE_PROMPT" } }), { status: 429, headers: { "content-type": "application/json", "retry-after-ms": "1" } })
      return new Response(JSON.stringify({ id, status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "PRIVATE_RESPONSE" }] }], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, output_tokens_details: { reasoning_tokens: 1 }, private: "PRIVATE_USAGE" } }), { headers: { "content-type": "application/json", "x-request-id": id } })
    }
    const model = new (provider === "openrouter" ? OpenRouterModel : ResponsesModel)({ provider, maxRequestBytes: 8 * 1024 * 1024, key: "PRIVATE_KEY", model: "fixture", maxOutput: 8, maxAttempts: 2, timeoutMs: 1_000, fetch, log })
    await Promise.all(["a", "b"].map((id) => model.generate({ ...context(id), messages: [{ role: "user", content: [{ kind: "text", text: id }] }] })))
    const records = lines.map((line) => JSON.parse(line))
    const ends = records.filter((record) => record.event === "model.generate.end")
    assert.deepEqual(ends.map((record) => [record.request, record.data.attempts]).sort(), [["a", 2], ["b", 1]])
    assert.ok(ends.every((record) => record.data.usage.totalTokens === 12 && record.data.usage.reasoningTokens === 1))
    assert.equal(records.filter((record) => record.event === "model.http.retry").length, 1)
    assert.ok(!lines.join("\n").includes("PRIVATE_"))
  }
})

test("only an explicit wire sink receives complete provider exchanges; diagnostics keep raw call facts without payloads", async () => {
  const lines: string[] = []
  const captured: WireRecord[] = []
  const log = new Logger("model", new LogConfig("trace"), { write: (line) => lines.push(line) })
  const argumentText = '{"path":"PRIVATE_PATH"}'
  const fetch: typeof globalThis.fetch = async () => new Response(JSON.stringify({ id: "wire", status: "completed", output: [{ type: "function_call", call_id: "call", name: "write_file", arguments: argumentText }] }), { headers: { "content-type": "application/json" } })
  const model = new ResponsesModel({ provider: "openai", maxRequestBytes: 8 * 1024 * 1024, key: "PRIVATE_KEY", model: "fixture", maxOutput: 8, maxAttempts: 1, timeoutMs: 1_000, fetch, log, wire: { capture: (record) => captured.push(record) } })
  await model.generate({ ...context("wire"), tools: [{ name: "write_file", description: "Write a file.", parameters: { type: "object", properties: { path: { type: "string" } } } }] })
  const [record] = captured
  assert.ok(record !== undefined && captured.length === 1)
  assert.deepEqual([record.provider, record.model, record.request, record.turn, record.attempt, record.status], ["openai", "fixture", "wire", 0, 1, 200])
  assert.ok(record.requestBody.includes("PRIVATE_PROMPT") && !record.requestBody.includes("PRIVATE_KEY"))
  assert.ok(record.responseBody?.includes("PRIVATE_PATH"))
  const end = lines.map((line) => JSON.parse(line)).find((held) => held.event === "model.generate.end")
  assert.deepEqual(end.data.calls, [{ tool: "write_file", argumentBytes: Buffer.byteLength(argumentText) }])
  assert.deepEqual(end.data.output, [`function_call:${argumentText.length}`], "the provider's output items stand by type and size, so a generation that came to nothing is read from the log")
  assert.equal(end.data.status, "completed")
  assert.ok(!lines.join("\n").includes("PRIVATE_"))
  const directory = mkdtempSync(join(tmpdir(), "berry-wire-"))
  try {
    new WireDirectory(directory).capture(record)
    const files = readdirSync(directory)
    assert.equal(files.length, 1)
    assert.deepEqual(JSON.parse(readFileSync(join(directory, files[0]!), "utf8")), record)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("provider tool schemas preserve optional operand omission", async () => {
  for (const provider of ["openai", "openrouter"] as const) {
    const parameters = { type: "object", required: ["path"], additionalProperties: false, properties: { path: { type: "string" }, text: { type: "string" }, from: { type: "string" } } }
    const model = new (provider === "openrouter" ? OpenRouterModel : ResponsesModel)({ provider, maxRequestBytes: 8 * 1024 * 1024, key: "fixture", model: "fixture", maxOutput: 100, maxAttempts: 1, timeoutMs: 1000, fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body))
      assert.equal(body.tools[0].strict, false)
      assert.deepEqual(body.tools[0].parameters, parameters)
      return new Response(JSON.stringify({ id: "optional", status: "completed", output: [{ type: "function_call", call_id: "write", name: "write_file", arguments: '{"path":"file.txt","text":"hello"}' }] }), { headers: { "content-type": "application/json" } })
    } })
    const generation = await model.generate({ ...context("optional"), tools: [{ name: "write_file", description: "Write text or an addressed value.", parameters }] })
    assert.deepEqual(generation.items, [{ kind: "call", tool: "write_file", arguments: { path: "file.txt", text: "hello" } }])
  }
})

test("request admission counts the complete native body and refuses excess before any provider attempt", async () => {
  const variants: readonly Context[] = [
    { ...context("history"), messages: Array.from({ length: 8 }, () => ({ role: "user" as const, content: [{ kind: "text" as const, text: 'Κείμενο "\\\n'.repeat(30) }] })) },
    { ...context("schema"), tools: [{ name: "choice", description: "Choose an operand.", parameters: { type: "object", properties: { target: { type: "string", enum: Array.from({ length: 30 }, (_, n) => `sha256:${n.toString(16).padStart(64, "0")}`) } } } }] },
    { ...context("arguments"), messages: [
      { role: "assistant", content: [], calls: [{ id: "request:0", tool: "work", args: { value: "argument".repeat(200) } }] },
      { role: "tool", call: "request:0", address: `sha256:${"0".repeat(64)}`, content: [{ kind: "text", text: "done" }] },
    ] },
    { ...context("media"), messages: [{ role: "user", content: [{ kind: "data", address: "1".repeat(64), mediaType: "image/png", data: new Uint8Array(2048) }] }] },
  ]
  for (const provider of ["openai", "openrouter"] as const) for (const input of variants) {
    let calls = 0
    let size = 0
    const original = JSON.stringify(input)
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      calls += 1
      size = Buffer.byteLength(String(init?.body))
      return new Response(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }), { headers: { "content-type": "application/json" } })
    }
    const create = (maxRequestBytes: number) => new (provider === "openrouter" ? OpenRouterModel : ResponsesModel)({ provider, key: "PRIVATE_KEY", model: "fixture", maxOutput: 8, maxRequestBytes, maxAttempts: 3, timeoutMs: 1000, fetch })
    await create(1_000_000).generate(input)
    const exact = size
    await create(exact).generate(input)
    assert.equal(calls, 2)
    await assert.rejects(create(exact - 1).generate(input), new RegExp(`model request exceeds ${exact - 1} bytes \\(${exact} bytes\\)`))
    assert.equal(calls, 2, "no network request or SDK retry may follow local admission failure")
    assert.equal(JSON.stringify(input), original, "budget enforcement must not rewrite or truncate the Context")
    assert.throws(() => create(0), /maxRequestBytes must be a positive integer/)
  }
})

test("provider failure and cancellation are distinguishable and preserve original failures", async () => {
  const lines: string[] = []
  const log = new Logger("model", new LogConfig("trace"), { write: (line) => lines.push(line) })
  const model = new ResponsesModel({ provider: "openai", maxRequestBytes: 8 * 1024 * 1024, key: "PRIVATE_KEY", model: "fixture", maxOutput: 8, maxAttempts: 1, timeoutMs: 1_000, log, fetch: async () => new Response(JSON.stringify({ error: { message: "PRIVATE_KEY PRIVATE_PROMPT" } }), { status: 400, headers: { "content-type": "application/json" } }) })
  await assert.rejects(model.generate(context("failure")), /400/)
  await assert.rejects(model.generate(context("cancelled"), AbortSignal.abort()), /abort/i)
  const records = lines.map((line) => JSON.parse(line))
  assert.equal(records.find((record) => record.event === "model.generate.failed")?.data.status, 400)
  assert.equal(records.find((record) => record.event === "model.generate.cancelled")?.level, "info")
  assert.ok(!lines.join("\n").includes("PRIVATE_"))
  const network = new ResponsesModel({ provider: "openai", maxRequestBytes: 8 * 1024 * 1024, key: "PRIVATE_KEY", model: "fixture", maxOutput: 8, maxAttempts: 1, timeoutMs: 1_000, log, fetch: async () => {
    throw new TypeError("PRIVATE_URL", { cause: Object.assign(new Error("PRIVATE_NETWORK"), { code: "UND_ERR_CONNECT_TIMEOUT" }) })
  } })
  await assert.rejects(network.generate(context("network")))
  assert.equal(lines.map((line) => JSON.parse(line)).find((record) => record.event === "model.http.failed")?.data.causeCode, "UND_ERR_CONNECT_TIMEOUT")
  assert.ok(!lines.join("\n").includes("PRIVATE_"))
})

test("a workflow budget stop reports pending work separately from result correspondence", async () => {
  const memory = new Memory(new VolatileStorage())
  const trace: (MachineTrace | ProcessorTrace)[] = []
  const bundle = compileSeed(readSource(new URL("./fixtures/workflow", import.meta.url).pathname), "workflow")
  const model = new ScriptedModel([ScriptedModel.bundle({ tool: "alpha_worker", args: {} }, { tool: "beta_worker", args: {} })])
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: () => model, observe: event => trace.push(event) })
  const initial = (await machine.start(bundle, memory.append(encodeJson({}), [])))
  await machine.run(1)
  assert.ok(trace.some((event) => event.kind === "machine.exhausted"), "the step cap ends the run with the exhausted event, never a fault")
  const report = checkWorkflow(memory, machine, initial.sessid, trace)
  assert.equal(report.mechanicsOk, true)
  assert.equal(report.checks["resultCorrespondence"]?.ok, true)
  assert.equal(report.completionOk, false)
  assert.equal(report.checks["resultsExactlyOnce"]?.ok, false)
  assert.equal(report.settlement.requested, 2)
  assert.equal(report.settlement.delivered, 0)
  assert.equal(report.settlement.pending.length, 2)
  assert.equal(report.ok, false, "an incomplete run is never accepted")
})

test("workflow accepts alternate paths and wording but rejects an incorrect final artifact", async () => {
  for (const variant of ["sequential", "parallel", "wrong-bytes", "wrong-edges", "wrong-reducer", "wrapped-results", "late-rejected-retry"]) {
    const parallel = variant === "parallel"
    const memory = new Memory(new VolatileStorage())
    const trace: (MachineTrace | ProcessorTrace)[] = []
    const bundle = compileSeed(readSource(new URL("./fixtures/workflow", import.meta.url).pathname), "workflow")
    const choose = (name: string): Model => ({ generate: async (context) => {
      if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
      const results = resultMessages(context)
      if (name === "workflow") {
        if (results.length === 0) return ScriptedModel.bundle({ tool: "alpha_worker", args: {} }, { tool: "beta_worker", args: {} })
        if (results.length === 2) return ScriptedModel.call("reducer", { results: ["ALPHA_COMPLETE", "BETA_COMPLETE"] })
        if (results.length === 3 && variant === "late-rejected-retry") return ScriptedModel.call("reducer", { results: [] })
        if (results.length === (variant === "late-rejected-retry" ? 4 : 3)) return ScriptedModel.call("store", { value: { label: variant === "wrong-bytes" ? "wrong" : "WORKFLOW_ARTIFACT", results: variant === "wrong-edges" ? [] : variant === "wrapped-results" ? { item: results.map((result) => result.address) } : results.slice(0, 3).map((result) => result.address) } })
        return ScriptedModel.say("Extra explanation. WORKFLOW_COMPLETE")
      }
      if (name === "reducer") return ScriptedModel.say(variant === "wrong-reducer" || context.system.includes('"results":[]') ? "REDUCER_REJECTED" : "REDUCER_COMPLETE")
      if (name.endsWith("_worker")) {
        const branch = name.split("_")[0]!
        return results.length === 0 ? ScriptedModel.bundle({ tool: `${branch}_shared`, args: {} }, { tool: `${branch}_private`, args: {} }) : ScriptedModel.say(`${branch.toUpperCase()}_COMPLETE`)
      }
      if (results.length === 0) {
        const store = { tool: "store", args: { value: name.toUpperCase() } }
        return parallel ? ScriptedModel.bundle(store, { tool: "load", args: { from: `sha256:${context.addresses[0]}` } }) : ScriptedModel.call(store.tool, store.args)
      }
      if (results.length === 1) return ScriptedModel.call("load", { from: results[0]!.address })
      return ScriptedModel.say(`${name.toUpperCase()}_OK`)
    } })
    const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: (target) => choose(readContextDescriptor(memory, target).name), observe: (event) => trace.push(event) })
    const initial = (await machine.start(bundle, memory.append(encodeJson({}), [])))
    await machine.run(32)
    const report = checkWorkflow(memory, machine, initial.sessid, trace)
    assert.equal(report.mechanicsOk, true)
    assert.equal(report.completionOk, true)
    assert.deepEqual(report.settlement.pending, [])
    assert.equal(report.artifactOk, !variant.startsWith("wrong-"))
    assert.equal(report.signals.exactResponse, false)
    assert.equal(report.ok, !variant.startsWith("wrong-"))
    assert.equal(report.checks["resultsExactlyOnce"]?.ok, true)
    assert.equal(trace.filter((event) => event.kind === "machine.model").length, trace.filter((event) => event.kind === "machine.model.end").length)
    assert.equal(trace.filter((event) => event.kind === "machine.tool.begin").length, 9)
    assert.equal(trace.filter((event) => event.kind === "machine.tool.end").length, 9)
    // The window's anatomy rides before every generation, and the cycle's seconds by owner after every one but the last.
    const windows = trace.filter((event): event is Extract<typeof event, { kind: "machine.window" }> => event.kind === "machine.window")
    assert.equal(windows.length, trace.filter((event) => event.kind === "machine.model").length)
    const seen = new Set<string>()
    for (const window of windows) {
      const identity = `${window.run}:${window.request}`
      if (!seen.has(identity)) assert.equal(window.stable, 0, "the first window cannot inherit another computation's prefix")
      seen.add(identity)
      assert.ok(trace.some(event => event.kind === "machine.model" && event.head === window.head && event.request === window.request && event.step === window.step))
      assert.ok(window.messages >= 1 && window.stable >= 0 && window.stable <= window.messages, `the prefix that stands is within the window: ${window.stable} of ${window.messages}`)
      assert.ok(window.bytes["system"]! > 0 && window.bytes["observation"]! > 0, "the system text and the observation are counted")
    }
    assert.ok(windows.slice(1).some((window) => window.stable >= 1), "a later window keeps a prefix of the one before")
    const cycles = trace.filter((event): event is Extract<typeof event, { kind: "machine.cycle" }> => event.kind === "machine.cycle")
    assert.ok(cycles.length >= 1 && cycles.every((cycle) => cycle.doorMs >= 0 && cycle.toolsMs >= 0 && cycle.overheadMs >= 0 && cycle.modelMs >= 0), `the cycle's seconds by owner: ${cycles.length}`)
  }
})
