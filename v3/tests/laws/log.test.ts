import assert from "node:assert/strict"
import test from "node:test"
import { SEVERITY, normalizeFields, nullLog, type Level, type LogRecord, type Sink } from "../../ports/log.ts"
import { LogHub } from "../../adapters/log/hub.ts"
import { ConsoleSink, parseLogDirective } from "../../adapters/log/console.ts"

const collector = (): { records: LogRecord[]; sink: Sink } => {
  const records: LogRecord[] = []
  return { records, sink: { handle: (record) => void records.push(record) } }
}

const hub = (level?: Level, levels?: Readonly<{ [k: string]: Level }>) => {
  const { records, sink } = collector()
  let clock = 1_700_000_000_000
  return {
    records,
    log: new LogHub({
      now: () => (clock += 1),
      sinks: [sink],
      ...(level !== undefined ? { level } : {}),
      ...(levels !== undefined ? { levels } : {}),
    }),
  }
}

test("the gate is one integer compare, and it comes first", () => {
  const quiet = hub()
  const channel = quiet.log.channel("machine.step")
  let built = 0
  const fields = () => {
    built += 1
    return { head: "main" }
  }
  channel.debug("pass started", fields)
  assert.equal(quiet.records.length, 0)
  // The law that makes trace calls affordable in a hot loop: a disabled
  // call does not even build its fields.
  assert.equal(built, 0)
  assert.equal(channel.enabled("debug"), false)
  assert.equal(channel.enabled("info"), true)
  // Levels are fixed at construction: logging is composition policy.
  const loud = hub(undefined, { "machine.step": "debug" })
  loud.log.channel("machine.step").debug("pass started", fields)
  assert.equal(built, 1)
  assert.equal(loud.records.length, 1)
  assert.equal(loud.records[0]?.fields["head"], "main")
})

test("severity is ordered so one compare decides", () => {
  assert.ok(SEVERITY.error > SEVERITY.warn)
  assert.ok(SEVERITY.warn > SEVERITY.info)
  assert.ok(SEVERITY.info > SEVERITY.debug)
  assert.ok(SEVERITY.debug > SEVERITY.trace)
})

test("a level set on a prefix lifts every channel under it", () => {
  const { records, log } = hub(undefined, { machine: "trace" })
  log.channel("machine.step.calls").trace("dispatching")
  log.channel("llm.openrouter").trace("chunk")
  assert.deepEqual(
    records.map((record) => record.channel),
    ["machine.step.calls"],
  )
})

test("a sink that throws never fails the work it was describing", () => {
  const { records, sink } = collector()
  const log = new LogHub({
    now: () => 1,
    sinks: [
      {
        handle: () => {
          throw new Error("console gone")
        },
      },
      sink,
    ],
  })
  log.channel("machine").info("still running")
  // The broken sink did not stop the good one, and nothing propagated.
  assert.equal(records.length, 1)
  // Nor does a field thunk that throws.
  log.channel("machine").info("second", () => {
    throw new Error("bad fields")
  })
  assert.equal(records.length, 1)
})

test("bound context rides every line of a child", () => {
  const { records, log } = hub()
  const child = log.channel("machine.step").child({ head: "main", pass: 3 })
  child.info("settled", { blocks: 2 })
  assert.equal(records[0]?.fields["head"], "main")
  assert.equal(records[0]?.fields["pass"], 3)
  assert.equal(records[0]?.fields["blocks"], 2)
})

test("time comes from the injected clock, never from the sink", () => {
  const { records, sink } = collector()
  new LogHub({ now: () => 42, sinks: [sink] }).channel("machine").info("tick")
  assert.equal(records[0]?.ts, 42)
})

test("credential-shaped keys are masked wherever they are nested", () => {
  const fields = normalizeFields({
    apiKey: "sk-or-v1-live",
    headers: { authorization: "Bearer sk-or-v1-live", accept: "text/event-stream" },
  })
  assert.equal(fields["apiKey"], "[redacted]")
  assert.equal((fields["headers"] as { [k: string]: unknown })["authorization"], "[redacted]")
  assert.equal((fields["headers"] as { [k: string]: unknown })["accept"], "text/event-stream")
})

test("a caller's field never overwrites the record's own shape", () => {
  const fields = normalizeFields({ level: "hostile", channel: "spoof", msg: "spoof", ts: 0 })
  assert.deepEqual(fields, { caller_level: "hostile", caller_channel: "spoof", caller_msg: "spoof", caller_ts: 0 })
})

test("errors, cycles and bigints survive normalization as fields", () => {
  const cyclic: { [k: string]: unknown } = { name: "loop" }
  cyclic["self"] = cyclic
  const fields = normalizeFields({ error: new Error("boom"), cyclic, size: 9_007_199_254_740_993n, gone: undefined })
  assert.equal((fields["error"] as { message: string }).message, "boom")
  assert.equal((fields["error"] as { type: string }).type, "Error")
  assert.equal((fields["cyclic"] as { [k: string]: unknown })["self"], "[circular]")
  assert.equal(fields["size"], "9007199254740993")
  assert.ok(!("gone" in fields))
})

test("every rendered line passes the composition redactor", () => {
  const lines: string[] = []
  const sink = new ConsoleSink({
    write: (line) => void lines.push(line),
    redact: (text) => text.replaceAll("sk-or-v1-live", "[redacted:14]"),
  })
  // The key-name mask cannot catch a credential pasted into a MESSAGE;
  // only the redactor can, and this is the door it must sit on.
  sink.handle({ ts: 0, level: "error", channel: "llm", msg: "auth failed for sk-or-v1-live", fields: {} })
  assert.ok(!lines[0]?.includes("sk-or-v1-live"))
  assert.ok(lines[0]?.includes("[redacted:14]"))
})

test("one record renders for a person or for a machine", () => {
  const record: LogRecord = { ts: 0, level: "info", channel: "machine.step", msg: "pass settled", fields: { blocks: 2 } }
  const lines: string[] = []
  new ConsoleSink({ write: (line) => void lines.push(line) }).handle(record)
  assert.match(lines[0]!, /INFO {2}machine\.step pass settled {2}blocks=2/)
  const json: string[] = []
  new ConsoleSink({ write: (line) => void json.push(line), json: true }).handle(record)
  assert.deepEqual(JSON.parse(json[0]!), {
    ts: 0,
    level: "info",
    channel: "machine.step",
    msg: "pass settled",
    blocks: 2,
  })
})

test("one record is one line, whatever the field holds", () => {
  const lines: string[] = []
  const sink = new ConsoleSink({ write: (line) => void lines.push(line) })
  // The shape a provider opens its text channel with, carried verbatim.
  sink.handle({ ts: 0, level: "debug", channel: "llm", msg: "first words", fields: { text: "\n\nHello there" } })
  assert.equal(lines[0]?.split("\n").length, 2, "one newline, at the end")
  assert.ok(lines[0]?.includes(String.raw`text="\n\nHello there"`))
})

test("the directive reads the shape every operator already knows", () => {
  assert.deepEqual(parseLogDirective("debug"), { level: "debug", levels: {} })
  assert.deepEqual(parseLogDirective("info,machine.step=debug, llm=trace "), {
    level: "info",
    levels: { "machine.step": "debug", llm: "trace" },
  })
  // Garbage never silences the machine: an unreadable token is skipped,
  // and the default stands.
  assert.deepEqual(parseLogDirective("shout,machine=verbose,=debug,machine.step="), { levels: {} })
  assert.deepEqual(parseLogDirective(undefined), { levels: {} })
})

test("the null log says nothing and stays a logger", () => {
  const logger = nullLog.channel("anything")
  logger.info("nothing")
  assert.equal(logger.enabled("error"), false)
  assert.equal(logger.child({ head: "main" }).enabled("error"), false)
})
