import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { createServer } from "node:http"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { test } from "node:test"
import { HostComputer } from "../adapters/host-computer.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { BlockDraft } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { Payload } from "../memory/payload.ts"
import { BashTool, SpawnTool, StdinTool, StopTool } from "../world/computer-tools.ts"
import type { Computer as ComputerPort, ComputerEvent, ComputerLaunch, ComputerProcess } from "../world/computer.ts"
import { FileGraph } from "../world/files.ts"
import { programToken } from "../world/launch.ts"
import { ComputerSessions } from "../world/process.ts"
import type { SessionNotice } from "../world/process.ts"

class FakeProcess implements ComputerProcess {
  readonly written: Uint8Array[] = []
  readonly #queue: ComputerEvent[] = []
  #notify: (() => void) | undefined
  #done = false
  #closed = false

  emit(event: ComputerEvent): void {
    this.#queue.push(event)
    if (event.kind === "exit") this.#done = true
    this.#notify?.()
  }

  write(bytes: Uint8Array): Promise<number> {
    if (this.#closed) return Promise.reject(new Error("closed"))
    this.written.push(bytes)
    return Promise.resolve(bytes.length)
  }

  close(): Promise<void> {
    this.#closed = true
    return Promise.resolve()
  }

  events(): AsyncIterable<ComputerEvent> {
    const process = this
    return (async function* () {
      for (;;) {
        while (process.#queue.length > 0) {
          const event = process.#queue.shift() as ComputerEvent
          yield event
          if (event.kind === "exit") return
        }
        if (process.#done) return
        await new Promise<void>((resolve) => { process.#notify = resolve })
        process.#notify = undefined
      }
    })()
  }

  stop(): Promise<void> {
    if (!this.#done) this.emit({ kind: "exit", code: null, signal: "SIGTERM" })
    return Promise.resolve()
  }
}

class FakeComputer implements ComputerPort {
  readonly processes: FakeProcess[] = []
  readonly launches: ComputerLaunch[] = []

  spawn(launch: ComputerLaunch): Promise<ComputerProcess> {
    this.launches.push(launch)
    const process = new FakeProcess()
    this.processes.push(process)
    return Promise.resolve(process)
  }
}

const until = async (predicate: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return
    await wait(2)
  }
  assert.fail("condition did not become true")
}

test("a persistent session publishes nothing before its spawn acknowledgement and preserves observed order", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"a".repeat(64)}`)
  const process = sessions.name(origin, 2)

  assert.equal(process, `process:${"a".repeat(64)}:2`)
  await sessions.open(process, { kind: "command", command: "fixture", wake: true })
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("one\n") })
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("two\n") })
  external.emit({ kind: "exit", code: 0, signal: null })
  await wait(0)
  assert.equal(notices.length, 0)

  sessions.commit(process)
  await until(() => notices.length === 3)
  assert.deepEqual(notices.map((notice) => {
    const part = notice.content[0]
    return part?.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value)
      ? (part.value as Readonly<Record<string, unknown>>)["event"]
      : undefined
  }), ["stdout", "stderr", "exit"])
  assert.equal(notices.every((notice) => notice.wake), true)
  await until(() => sessions.live().length === 0)
  const gone = await sessions.prepareStop(process)
  assert.equal(gone.terminal, "gone")
  gone.commit()
  await assert.rejects(sessions.prepareStop("process:unknown:0"), /no process named/)
  await sessions.shutdown()
})

test("spawn carries the observed prefix through a selected event without competing process inputs", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"d".repeat(64)}`)
  const invocation = { output, at: 3, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })

  const pending = tool.invoke({ command: "fixture", wake: true, waitFor: "stdout", timeoutMs: 100 }, undefined, invocation)
  await until(() => computer.processes.length === 1)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("boot\n") })
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("ready\n") })
  const content = await pending
  assert.deepEqual(content[1], { kind: "json", value: { process: sessions.name(output, 3), sequence: 0, event: "stderr", bytes: 5 } })
  assert.deepEqual(content[2], { kind: "text", text: "boot\n" })
  assert.deepEqual(content[3], { kind: "json", value: { process: sessions.name(output, 3), sequence: 1, event: "stdout", bytes: 6 } })
  assert.deepEqual(content[4], { kind: "text", text: "ready\n" })
  assert.equal(notices.length, 0)

  tool.committed(invocation)
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("later\n") })
  await until(() => notices.length === 1)
  assert.deepEqual(notices[0]?.content[0], { kind: "json", value: { process: sessions.name(output, 3), sequence: 2, event: "stderr", bytes: 6 } })
  await sessions.shutdown()
})

test("a quiet awaited spawn survives its wall: the receipt states outcome timeout and the session stays live", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 1 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"e".repeat(64)}`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })

  const content = await tool.invoke({ command: "silent", wake: true, waitFor: "event", timeoutMs: 2 }, undefined, invocation)
  assert.deepEqual(content, [{
    kind: "json",
    value: {
      ok: true,
      process: sessions.name(output, 0),
      state: "running",
      launch: { kind: "command", command: "silent", wake: true },
      awaited: "event",
      outcome: "timeout",
    },
  }])
  tool.committed(invocation)
  assert.equal(sessions.live().length, 1)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("late\n") })
  await until(() => notices.length === 1)
  await sessions.shutdown()
})

test("an awaited spawn with a requested route that times out says the route is unpublished and names the buffered pipe; the line's arrival publishes it", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 1 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"d".repeat(64)}`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })

  const content = await tool.invoke({ command: "quiet-server", waitFor: "stdout", timeoutMs: 2, route: { from: "/url", title: "quiet" } }, undefined, invocation)
  const receipt = content[0]?.kind === "json" ? content[0].value as Record<string, unknown> : undefined
  assert.equal(receipt?.["outcome"], "timeout")
  assert.equal(receipt?.["route"], "unpublished")
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /^\[the route is not published and the glass raises no tab — no stdout arrived within 2 ms: the program printed nothing yet, or its stdout is block-buffered behind the pipe .*; the process keeps running, and the route publishes when the selected line arrives\]\n$/)
  tool.committed(invocation)
  // the late line still publishes: the wall was an outcome, not the session's death
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"url":"http://127.0.0.1:8765/"}\n') })
  await until(() => sessions.route(sessions.name(output, 0)) !== undefined)
  await sessions.shutdown()
})

test("a process terminal before the selected spawn event is the unsuccessful spawn receipt with its observed prefix", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 1 })
  sessions.connect(() => undefined)
  const output = Address.parse(`sha256:${"f".repeat(64)}`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })

  const pending = tool.invoke({ command: "finite", waitFor: "stdout", timeoutMs: 100 }, undefined, invocation)
  await until(() => computer.processes.length === 1)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("cannot start\n") })
  external.emit({ kind: "exit", code: 1, signal: null })
  const content = await pending
  assert.deepEqual(content, [
    {
      kind: "json",
      // the spawn happened: the process ending before its first stdout is
      // an outcome on the receipt beside the observed prefix, not a refusal —
      // and the state is read when the receipt is written, so it is exited
      // beside its terminal, never running
      value: {
        ok: true,
        process: sessions.name(output, 0),
        state: "exited",
        launch: { kind: "command", command: "finite" },
        awaited: "stdout",
        outcome: "terminated",
      },
    },
    { kind: "json", value: { process: sessions.name(output, 0), sequence: 0, event: "stderr", bytes: 13 } },
    { kind: "text", text: "cannot start\n" },
    { kind: "json", value: { process: sessions.name(output, 0), sequence: 1, event: "exit", code: 1, signal: null } },
  ])
  tool.committed(invocation)
  await until(() => sessions.live().length === 0)
  await sessions.shutdown()
})

test("a failed process-event observer cannot hide the physical terminal", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 1 })
  sessions.connect(() => { throw new Error("observer failed") })
  const output = Address.parse(`sha256:${"9".repeat(64)}`)
  const processName = sessions.name(output, 0)
  await sessions.open(processName, { kind: "command", command: "fixture" })
  sessions.commit(processName)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "exit", code: 0, signal: null })

  await Promise.race([
    sessions.shutdown(),
    wait(100).then(() => { throw new Error("shutdown did not observe the terminal") }),
  ])
})

test("a committed stop result consumes its terminal process event", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 1 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"b".repeat(64)}`)
  const process = sessions.name(output, 0)
  await sessions.open(process, { kind: "command", command: "fixture" })
  sessions.commit(process)

  const invocation = { output, at: 1, tool: "stop", args: { process }, references: new Map<string, Address>() }
  const tool = new StopTool(sessions)
  const content = await tool.invoke({ process }, undefined, invocation)
  assert.deepEqual(content, [{ kind: "json", value: { ok: true, process, terminal: "exit" } }])
  assert.equal(notices.length, 0)

  tool.committed(invocation)
  await wait(0)
  assert.equal(notices.length, 0)
  await sessions.shutdown()
})

test("an interrupted stop releases its prepared terminal event", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 1 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"c".repeat(64)}`)
  const process = sessions.name(output, 0)
  await sessions.open(process, { kind: "command", command: "fixture" })
  sessions.commit(process)
  const invocation = { output, at: 1, tool: "stop", args: { process }, references: new Map<string, Address>() }
  const tool = new StopTool(sessions)
  const controller = new AbortController()

  const stopping = tool.invoke({ process }, controller.signal, invocation)
  controller.abort()
  await assert.rejects(stopping, { name: "AbortError" })
  await until(() => notices.length === 1)
  assert.deepEqual(notices[0]?.content[0], { kind: "json", value: { process, sequence: 0, event: "exit", code: null, signal: "SIGTERM" } })
  await sessions.shutdown()
})

test("power-on revives each session alive in the record, quietly, with its sequence intact; a recorded death never revives", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const tag = memory.append(BlockDraft.data([], "world"))
  const output = memory.append(BlockDraft.output({ status: "completed", items: [{ kind: "call", tool: "spawn", args: { command: "fixture" } }] }, tag))
  const alive = `process:${output.digest}:0`
  const exited = `process:${output.digest}:1`
  const stopped = `process:${output.digest}:2`
  const receipt = (process: string) => memory.append(BlockDraft.result(output, [{ kind: "json", value: { ok: true, process, state: "running", launch: { kind: "command", command: "fixture" } } }]))
  const addresses = [
    output,
    // a hard crash records nothing after ordinary output — alive in the record
    receipt(alive),
    memory.append(BlockDraft.input([{ kind: "json", value: { process: alive, sequence: 7, event: "stdout", bytes: 2 } }, { kind: "text", text: "ok" }], output, "process")),
    // death on the event road
    receipt(exited),
    memory.append(BlockDraft.input([{ kind: "json", value: { process: exited, sequence: 0, event: "exit", code: 0, signal: null } }], output, "process")),
    // death consumed into a stop receipt
    receipt(stopped),
    memory.append(BlockDraft.result(output, [{ kind: "json", value: { ok: true, process: stopped, terminal: "exit" } }])),
  ]
  const blocks = addresses.map((address) => memory.get(address)).filter((block) => block !== undefined)
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))

  sessions.restore(blocks)
  await until(() => notices.length === 1)
  const part = notices[0]?.content[0]
  assert.deepEqual(part, { kind: "json", value: { process: alive, sequence: 8, event: "revived" } })
  assert.equal(notices[0]?.wake, false)
  assert.deepEqual(sessions.live().map((held) => held.process), [alive])
  await sessions.shutdown()
})

test("revival reapplies the recorded route selector to the restarted process instead of reviving an old endpoint", async (t) => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const tag = memory.append(BlockDraft.data([], "world"))
  const output = memory.append(BlockDraft.output({ status: "completed", items: [{ kind: "call", tool: "spawn", args: { command: "server" } }] }, tag))
  const process = `process:${output.digest}:0`
  const receipt = memory.append(BlockDraft.result(output, [{
    kind: "json",
    value: {
      ok: true,
      process,
      state: "running",
      launch: { kind: "command", command: "server", route: { from: "/endpoint", title: "service" } },
    },
  }]))
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  t.after(() => sessions.shutdown().catch(() => undefined))
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const recorded = memory.get(receipt)
  assert.ok(recorded !== undefined)
  sessions.restore([recorded])
  await until(() => computer.processes.length === 1)

  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"endpoint":"http://127.0.0.1:7444/?new=lease"}\n') })
  await until(() => sessions.route(process) !== undefined)
  assert.deepEqual(sessions.route(process), { process, target: "http://127.0.0.1:7444/?new=lease", title: "service", raise: true })
  // the row stands on the program's word; the tab waits for a presentable answer nothing here gives
  assert.deepEqual(sessions.views(), [])
  await until(() => notices.some((notice) => notice.content.some((part) => part.kind === "text" && part.text.includes("live route address"))))
  const record = notices.flatMap((notice) => notice.content).flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.doesNotMatch(record, /7444|lease/)
  await sessions.shutdown()
})

test("the seeded MCP gateway owns one persistent stdio server and bounded clients share it", { timeout: 10_000 }, async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-mcp-"))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const memory = volatileMemory()
  const computer = new HostComputer({ root: workspace, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 50 })
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 20, stopGraceMs: 50 })
  t.after(() => sessions.shutdown())
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const gatewayBytes = new Uint8Array(readFileSync(join(import.meta.dirname, "..", "seed", "mcp-gateway")))
  const clientBytes = new Uint8Array(readFileSync(join(import.meta.dirname, "..", "seed", "mcp-client")))
  const gateway = Payload.fromBytes(memory, gatewayBytes, "application/octet-stream", "world").descriptor
  const client = Payload.fromBytes(memory, clientBytes, "application/octet-stream", "world").descriptor
  const fixture = join(import.meta.dirname, "fixtures", "mcp-server.mjs")
  const sessionName = "process:mcp:0"

  await sessions.open(sessionName, {
    kind: "command",
    command: `${programToken(gateway)} --socket .mcp/fixture.sock -- ${process.execPath} ${fixture}`,
    programs: [{ address: gateway, bytes: gatewayBytes }],
    wake: true,
  })
  sessions.commit(sessionName)
  await until(() => notices.some((notice) => notice.content.some((part) => part.kind === "text" && part.text.includes('"event":"ready"'))))

  const missingInput = await sessions.run({ kind: "command", command: programToken(client), programs: [{ address: client, bytes: clientBytes }] }, { timeoutMs: 3_000 })
  assert.equal(missingInput.exitCode, 1)
  const missingFault = new TextDecoder().decode(missingInput.stderr)
  assert.match(missingFault, /"code":"input_invalid"/)
  assert.doesNotMatch(missingFault, /Unexpected end of JSON input/)

  const malformedInput = await sessions.run({ kind: "command", command: programToken(client), programs: [{ address: client, bytes: clientBytes }] }, { input: "{", timeoutMs: 3_000 })
  assert.equal(malformedInput.exitCode, 1)
  assert.match(new TextDecoder().decode(malformedInput.stderr), /"code":"input_invalid","message":"input must be valid JSON"/)

  const listed = await sessions.run({ kind: "command", command: programToken(client), programs: [{ address: client, bytes: clientBytes }] }, {
    input: JSON.stringify({ socket: ".mcp/fixture.sock" }),
    timeoutMs: 3_000,
  })
  assert.equal(listed.exitCode, 0)
  const catalog = JSON.parse(new TextDecoder().decode(listed.stdout))
  assert.equal(catalog.tools[0].name, "echo")

  const called = await sessions.run({ kind: "command", command: programToken(client), programs: [{ address: client, bytes: clientBytes }] }, {
    input: JSON.stringify({ socket: ".mcp/fixture.sock", tool: "echo", args: { value: "true" } }),
    timeoutMs: 3_000,
  })
  assert.equal(called.exitCode, 0)
  const result = JSON.parse(new TextDecoder().decode(called.stdout))
  assert.equal(result.content[0].text, '{"value":true}')

  const invocation = {
    output: client,
    at: 0,
    tool: "bash",
    args: {},
    references: new Map([[`#${client.digest.slice(0, 12)}`, client]]),
  }
  const framed = await new BashTool({ sessions, memory }, new SpawnTool({ sessions, memory })).invoke({
    command: `#${client.digest.slice(0, 12)}`,
    framing: "files",
    input: JSON.stringify({ socket: ".mcp/fixture.sock", tool: "image", args: {} }),
  }, undefined, invocation)
  const fileIndex = framed.find((part) => part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value) && "bindings" in part.value)
  const payloadPart = framed.find((part) => part.kind === "block")
  assert.ok(fileIndex?.kind === "json")
  assert.ok(payloadPart?.kind === "block")
  assert.deepEqual(fileIndex.value, { kind: "files", bindings: ["mcp/image-0.png"] })
  assert.deepEqual(Payload.open(memory, payloadPart.block).bytes(), new Uint8Array([1, 2, 3]))
  const stopped = await sessions.prepareStop(sessionName)
  assert.equal(stopped.terminal, "exit")
  stopped.commit()
})

test("bounded stdout becomes one caller-declared typed payload without media sniffing", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-media-"))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const memory = volatileMemory()
  const computer = new HostComputer({ root: workspace, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 50 })
  const sessions = new ComputerSessions({ computer, memory, stopGraceMs: 50 })
  t.after(() => sessions.shutdown())
  sessions.connect(() => undefined)
  const tool = new BashTool({ sessions, memory }, new SpawnTool({ sessions, memory }))
  const program = Payload.fromBytes(memory, new TextEncoder().encode("#!/usr/bin/env node\nprocess.stdout.write(Buffer.from([1,2,3]))"), "application/octet-stream", "world").descriptor
  const command = `#${program.digest.slice(0, 12)}`
  const invocation = { output: program, at: 0, tool: "bash", args: { command }, references: new Map([[command, program]]) }
  const content = await tool.invoke({ command, stdoutMediaType: "image/png" }, undefined, invocation)
  const payloadPart = content.find((part) => part.kind === "block")
  const declaration = content.find((part) => part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value) && "bindings" in part.value)

  assert.ok(payloadPart?.kind === "block")
  assert.deepEqual(declaration?.kind === "json" ? declaration.value : undefined, { kind: "payload", bindings: ["stdout"] })
  assert.equal(content.at(-1)?.kind, "block", "the declaration's typed suffix remains exact")
  const payload = Payload.open(memory, payloadPart.block)
  assert.equal(payload.mediaType, "image/png")
  assert.deepEqual(payload.bytes(), new Uint8Array([1, 2, 3]))
  await assert.rejects(tool.invoke({ command, framing: "files", stdoutMediaType: "image/png" }, undefined, invocation), /exclusive/)
})

test("declared file envelopes can enter as one nested Tree", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-file-tree-"))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const memory = volatileMemory()
  const computer = new HostComputer({ root: workspace, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 50 })
  const sessions = new ComputerSessions({ computer, memory, stopGraceMs: 50 })
  t.after(() => sessions.shutdown())
  sessions.connect(() => undefined)
  const lines = [
    JSON.stringify({ path: "images/a.png", mediaType: "image/png", base64: "AQI=" }),
    JSON.stringify({ path: "notes/a.txt", mediaType: "text/plain", base64: "aGk=" }),
  ].join("\n")
  const source = `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(lines)}); process.stderr.write("diagnostic")`
  const program = Payload.fromBytes(memory, new TextEncoder().encode(source), "application/octet-stream", "world").descriptor
  const command = `#${program.digest.slice(0, 12)}`
  const content = await new BashTool({ sessions, memory }, new SpawnTool({ sessions, memory })).invoke({ command, framing: "tree" }, undefined, {
    output: program,
    at: 0,
    tool: "bash",
    args: { command, framing: "tree" },
    references: new Map([[command, program]]),
  })
  const root = content.find((part) => part.kind === "block")
  const declaration = content.find((part) => part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value) && "bindings" in part.value)
  assert.ok(root?.kind === "block")
  assert.deepEqual(declaration?.kind === "json" ? declaration.value : undefined, { files: ["images/a.png", "notes/a.txt"], kind: "tree", bindings: ["files"] })
  assert.equal(content.at(-1)?.kind, "block", "stderr stands before the exact binding suffix")
  const node = new FileGraph(memory).write(root.block)
  assert.equal(node.kind, "tree")
  assert.deepEqual(node.kind === "tree" ? node.entries.map((entry) => entry.label) : [], ["images", "notes"])
})

test("THE WALL IS DATA: a foreground wall that stood is an outcome on the receipt beside everything the process said, and the words teach the background gesture", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const pending = sessions.run({ kind: "command", command: "apt-get install everything" }, { timeoutMs: 40 })
  await until(() => computer.processes.length === 1)
  computer.processes[0]?.emit({ kind: "stdout", bytes: new TextEncoder().encode("Unpacking ffmpeg...") })
  const result = await pending
  assert.equal(result.outcome, "timeout")
  assert.equal(result.signal, "SIGTERM")
  assert.equal(result.exitCode, null)
  assert.ok(result.ms >= 40)
  assert.equal(new TextDecoder().decode(result.stdout), "Unpacking ffmpeg...")
  const receipt = new BashTool({ sessions, memory }, new SpawnTool({ sessions, memory }))
  const projected = await (async () => {
    const shown = new FakeComputer()
    const bounded = new ComputerSessions({ computer: shown, memory, launchWindowMs: 0, stopGraceMs: 5 })
    bounded.connect(() => undefined)
    const tool = new BashTool({ sessions: bounded, memory }, new SpawnTool({ sessions: bounded, memory }))
    const invoked = tool.invoke({ command: "apt-get install everything", timeoutMs: 40 })
    await until(() => shown.processes.length === 1)
    shown.processes[0]?.emit({ kind: "stdout", bytes: new TextEncoder().encode("Unpacking ffmpeg...") })
    return invoked
  })()
  void receipt
  const status = projected[0]
  assert.ok(status?.kind === "json" && typeof status.value === "object" && status.value !== null && !Array.isArray(status.value))
  const value = status.value as Record<string, unknown>
  assert.equal(value["ok"], true)
  assert.equal(value["outcome"], "timeout")
  assert.equal(value["signal"], "SIGTERM")
  assert.equal(typeof value["ms"], "number")
  const words = projected[1]
  assert.ok(words?.kind === "text")
  assert.match(words.text, /the foreground wall stood at \d+ ms and the process was stopped/)
  assert.match(words.text, /background true/)
  assert.deepEqual(projected[2], { kind: "text", text: "stdout\nUnpacking ffmpeg..." })
})

test("the caller's observation policy: terminal omits unselected streams and wakes only on process end; the recorded launch carries it", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"c".repeat(64)}`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "server" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("GET /api 200\n") })
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("warn\n") })
  external.emit({ kind: "exit", code: 0, signal: null })
  await until(() => notices.length === 1)
  // Presentation traffic is not causal history while the process runs; the
  // terminal is a selecting act and carries the hold as its prefix, in order.
  assert.deepEqual(notices.map((notice) => notice.wake), [true])
  assert.deepEqual(notices[0]?.content.flatMap((part) => part.kind === "text" ? [part.text] : []), ["GET /api 200\n", "warn\n"])
  assert.deepEqual(notices[0]?.content[notices[0].content.length - 1], { kind: "json", value: { process, sequence: 2, event: "exit", code: 0, signal: null } })
  // the policy rides the recorded launch, so revival restores it
  assert.deepEqual(sessions.describe({ kind: "command", command: "server" }), { kind: "command", command: "server" })
  await sessions.shutdown()
})

test("a written-to terminal-policy session owes one waking answer: the next output wakes once, later output stays quiet", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"c".repeat(63)}d`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "terminal" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess

  // everyone else's traffic is not admitted
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("operator typing\n") })
  await wait(0)
  assert.equal(notices.length, 0)

  // the machine wrote: the next output is its owed waking answer
  await sessions.write(process, new TextEncoder().encode("date\n"))
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("$ date\nFri\n") })
  await until(() => notices.length === 1)
  assert.equal(notices[0]?.wake, true)

  // the debt is one answer, not a subscription
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("more typing\n") })
  await wait(0)
  assert.equal(notices.length, 1)
  await sessions.shutdown()
})

test("THE QUIET SESSION holds stream noise and its end wakes once, carrying what stood", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"c".repeat(63)}f`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "watcher" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("tick\n") })
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("access\n") })
  external.emit({ kind: "exit", code: 7, signal: null })
  await until(() => notices.length === 1)
  assert.equal(notices[0]?.wake, true)
  assert.deepEqual(notices[0]?.content.flatMap((part) => part.kind === "text" ? [part.text] : []), ["tick\n", "access\n"])
  assert.deepEqual(notices[0]?.content[notices[0].content.length - 1], { kind: "json", value: { process, sequence: 2, event: "exit", code: 7, signal: null } })
  await sessions.shutdown()
})

test("a launch route selects and redacts a third-party JSON endpoint even on a terminal-policy stream", async (t) => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  t.after(() => sessions.shutdown().catch(() => undefined))
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"c".repeat(63)}a`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "viewer", route: { from: "/url", title: "panel" } })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  const key = "5ecret5ecret5ecret5ecret5ecret5e"
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode(`routine log\n{"type":"server-started","port":7319,"origin":"http://127.0.0.1:7319","key":"${key}","url":"http://127.0.0.1:7319/?key=${key}"}\n`) })
  await until(() => notices.length >= 1)
  assert.deepEqual(sessions.route(process), { process, target: `http://127.0.0.1:7319/?key=${key}`, title: "panel", raise: true })
  assert.deepEqual(sessions.views(), []) // no upstream answers here: the row stands, the tab waits
  const spoken = notices[0]?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("") ?? ""
  assert.equal(notices[0]?.wake, false)
  assert.match(spoken, /server-started/)
  assert.match(spoken, /"url":"\[live route address/)
  assert.match(spoken, /"origin":"\[live route address/)
  assert.match(spoken, /live route published: "panel" at \/route\/process%3A/)
  assert.doesNotMatch(spoken, /routine log/)
  // the endpoint's spellings are private; a bare port number is not an endpoint
  assert.doesNotMatch(spoken, /127\.0\.0\.1:7319|http:\/\/127/)
  assert.doesNotMatch(spoken, /5ecret/)
  assert.match(spoken, /"key":"\[live route address/)
  assert.match(spoken, /"port":7319/)
  // the machine's own GET is the liveness evidence: a route event, admitted quietly, naming the door and never the endpoint
  await until(() => notices.some((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string }).event === "route")))
  const evidence = notices.find((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string }).event === "route"))
  assert.equal(evidence?.wake, false)
  const status = evidence?.content[0]?.kind === "json" ? evidence.content[0].value as { door?: string; upstream?: { error?: string } } : undefined
  assert.equal(status?.door, `/route/${encodeURIComponent(process)}/`)
  const record = notices.flatMap((notice) => notice.content).flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.doesNotMatch(record, /127\.0\.0\.1:7319|5ecret/)
  await sessions.shutdown()
})

test("stdin from writes the named Payload's raw bytes — the record reaches a process without a workspace copy", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const origin = Address.parse(`sha256:${"c".repeat(63)}e`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "terminal" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  const tool = new StdinTool(sessions, memory)
  const bytes = new Uint8Array([0, 159, 146, 150])
  const payload = Payload.fromBytes(memory, bytes, "application/octet-stream", "world")
  const output = Address.parse(`sha256:${"d".repeat(64)}`)
  const invocation = { output, at: 0, tool: "stdin", args: {}, references: new Map([["#feed", payload.descriptor]]) }

  const content = await tool.invoke({ process, from: "#feed" }, undefined, invocation)
  assert.deepEqual(content[0], { kind: "json", value: { ok: true, process, written: 4, ended: false } })
  assert.deepEqual(external.written[0], bytes)

  // the byte face is one law: an all-text data block crosses by address too
  const note = memory.append(BlockDraft.data([{ kind: "text", text: "run\n" }]))
  invocation.references.set("#note", note)
  const spoken = await tool.invoke({ process, from: "#note" }, undefined, invocation)
  assert.deepEqual(spoken[0], { kind: "json", value: { ok: true, process, written: 4, ended: false } })
  assert.deepEqual(external.written[1], new TextEncoder().encode("run\n"))
  const mixed = memory.append(BlockDraft.data([{ kind: "json", value: { ok: true } }]))
  invocation.references.set("#mixed", mixed)
  await assert.rejects(tool.invoke({ process, from: "#mixed" }, undefined, invocation), /byte or textual value/)

  // the gate teaches: exactly one road in, and line rides text alone
  await assert.rejects(tool.invoke({ process, text: "x", from: "#feed" }, undefined, invocation), /exactly one of text and from/)
  await assert.rejects(tool.invoke({ process, from: "#feed", line: true }, undefined, invocation), /line rides text alone/)
  await assert.rejects(tool.invoke({ process }, undefined, invocation), /exactly one of text and from/)
  await sessions.shutdown()
})

test("an empty-text awaited stdin is the pull: nothing is written and the result carries the next selected event", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const origin = Address.parse(`sha256:${"c".repeat(63)}e`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "terminal" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  const tool = new StdinTool(sessions, volatileMemory())

  const pending = tool.invoke({ process, text: "", waitFor: "stdout", timeoutMs: 200 })
  await wait(0)
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("the late answer\n") })
  const content = await pending
  assert.deepEqual(content[0], {
    kind: "json",
    value: { ok: true, process, written: 0, ended: false, awaited: "stdout", outcome: "event" },
  })
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : [])
  assert.deepEqual(spoken, ["the late answer\n"])
  await sessions.shutdown()
})

test("THE HOLD: unselected output under a quiet policy stands for the pull, coalesced by stream, and what the pull leaves stays held", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"d".repeat(63)}1`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "server" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"type":"screen-added"}\n') })
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"type":"user-event","choice":"a"}\n') })
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("warn\n") })
  await wait(10)
  // nothing entered the record: the policy omits, the hold keeps
  assert.equal(notices.length, 0)
  const tool = new StdinTool(sessions, volatileMemory())
  const pulled = await tool.invoke({ process, text: "", waitFor: "stdout", timeoutMs: 200 })
  assert.deepEqual(pulled[0], { kind: "json", value: { ok: true, process, written: 0, ended: false, awaited: "stdout", outcome: "event", held: 1 } })
  // the two stdout frames coalesced into one stood frame; the later stderr stays held for its own pull
  assert.deepEqual(pulled.flatMap((part) => part.kind === "text" ? [part.text] : []), ['{"type":"screen-added"}\n{"type":"user-event","choice":"a"}\n'])
  const rest = await tool.invoke({ process, text: "", waitFor: "stderr", timeoutMs: 200 })
  assert.deepEqual(rest.flatMap((part) => part.kind === "text" ? [part.text] : []), ["warn\n"])
  assert.equal(notices.length, 0)
  await sessions.shutdown()
})

test("THE FILTERED PULL: a filter keeps the matching lines of the carried frames, counts what it left out, and refuses a pattern that does not parse", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const origin = Address.parse(`sha256:${"e".repeat(63)}2`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "server" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("GET / 200\nerror: db down\nGET /x 200\n") })
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("error: retrying\nGET /y 200") })
  await wait(10)
  const tool = new StdinTool(sessions, memory)
  const pulled = await tool.invoke({ process, text: "", waitFor: "stdout", timeoutMs: 200, filter: "^error" })
  assert.deepEqual(pulled[0], { kind: "json", value: { ok: true, process, written: 0, ended: false, awaited: "stdout", outcome: "event", held: 1, filter: "^error", filtered: { matched: 2, omitted: 3 } } })
  assert.deepEqual(pulled.flatMap((part) => part.kind === "text" ? [part.text] : []), ["error: db down\nerror: retrying\n"])
  // the frame's own fact stays: the bytes that came, before the filter
  const frame = pulled[1]
  assert.ok(frame?.kind === "json" && CanonicalCodec.isRecord(frame.value) && frame.value["event"] === "stdout")
  assert.equal(frame.kind === "json" && CanonicalCodec.isRecord(frame.value) ? frame.value["bytes"] : undefined, 62)
  await assert.rejects(tool.invoke({ process, text: "", waitFor: "stdout", timeoutMs: 20, filter: "(" }), /stdin\.filter is not a regular expression/)
  await assert.rejects(tool.invoke({ process, text: "", filter: "^error" }), /stdin\.filter rides an awaited observation/)
  await sessions.shutdown()
})

test("THE HOLD leads every selecting act: a real write's wait carries the hold as prefix and is answered only by what follows; the terminal carries it too", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"d".repeat(63)}2`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "shell" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("old\n") })
  await wait(10)
  const pending = sessions.writeAwaiting(process, new TextEncoder().encode("cmd\n"), "stdout", 200)
  await wait(10)
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("answer\n") })
  const awaited = await pending
  assert.equal(awaited.outcome, "event")
  assert.equal(awaited.held, 1)
  assert.deepEqual(awaited.content.flatMap((part) => part.kind === "text" ? [part.text] : []), ["old\n", "answer\n"])
  // the last words before death ride the terminal receipt, in order, and wake
  const dying = sessions.name(origin, 1)
  await sessions.open(dying, { kind: "command", command: "server" })
  sessions.commit(dying)
  const second = computer.processes[1] as FakeProcess
  second.emit({ kind: "stderr", bytes: new TextEncoder().encode("fatal: out of memory\n") })
  second.emit({ kind: "exit", code: 137, signal: null })
  await until(() => notices.length === 1)
  assert.equal(notices[0]?.wake, true)
  const spoken = notices[0]?.content.flatMap((part) => part.kind === "text" ? [part.text] : []) ?? []
  assert.deepEqual(spoken, ["fatal: out of memory\n"])
  const last = notices[0]?.content[notices[0].content.length - 1]
  assert.deepEqual(last, { kind: "json", value: { process: dying, sequence: 1, event: "exit", code: 137, signal: null } })
  await sessions.shutdown()
})

test("THE HOLD is bounded: the oldest bytes fall off at a line, counted on the receipt that carries what stood", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, heldBytes: 16 })
  sessions.connect(() => undefined)
  const origin = Address.parse(`sha256:${"d".repeat(63)}3`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "chatty" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("aaaaaaaa\n") })
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("bbbbbbbb\n") })
  await wait(10)
  const tool = new StdinTool(sessions, volatileMemory())
  const pulled = await tool.invoke({ process, text: "", waitFor: "stdout", timeoutMs: 200 })
  assert.deepEqual(pulled[0], { kind: "json", value: { ok: true, process, written: 0, ended: false, awaited: "stdout", outcome: "event", held: 1, dropped: { frames: 0, bytes: 9 } } })
  assert.deepEqual(pulled.flatMap((part) => part.kind === "text" ? [part.text] : []), ["bbbbbbbb\n"])
  await sessions.shutdown()
})

test("a pane view stands from the program's drive attach, stated as a pane event: a launcher that dies at argv raises no tab", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, door: "http://127.0.0.1:1" })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"d".repeat(63)}7`)
  // the launcher that dies at argv: provisioned, never driven, never a view
  const dead = sessions.name(origin, 0)
  await sessions.open(dead, { kind: "command", command: "browser", pane: { title: "YouTube" } })
  sessions.commit(dead)
  assert.deepEqual(sessions.views(), [])
  const first = computer.processes[0] as FakeProcess
  first.emit({ kind: "stderr", bytes: new TextEncoder().encode('{"error":"unknown or invalid shared-browser option --url https://x"}\n') })
  first.emit({ kind: "exit", code: 2, signal: null })
  await until(() => notices.some((notice) => JSON.stringify(notice.content).includes('"exit"')))
  assert.deepEqual(sessions.views(), [])
  assert.equal(notices.some((notice) => JSON.stringify(notice.content).includes('"pane"')), false)
  // the one that drives: the attach is the evidence, recorded and quiet, and the view stands until death
  const live = sessions.name(origin, 1)
  await sessions.open(live, { kind: "command", command: "browser", pane: { title: "YouTube" } })
  sessions.commit(live)
  assert.deepEqual(sessions.views(), [])
  const session = sessions.paneByProcess(live)
  assert.ok(session !== undefined)
  session.attachDriver({ relay: () => undefined, close: () => undefined })
  await until(() => notices.some((notice) => JSON.stringify(notice.content).includes('"pane"')))
  const evidence = notices.find((notice) => JSON.stringify(notice.content).includes('"pane"'))
  assert.equal(evidence?.wake, false)
  assert.deepEqual(evidence?.content[0], { kind: "json", value: { process: live, sequence: 0, event: "pane", title: "YouTube" } })
  assert.match(evidence?.content[1]?.kind === "text" ? evidence.content[1].text : "", /pane "YouTube" is driven/)
  assert.deepEqual(sessions.views(), [{ kind: "pane", process: live, title: "YouTube", raise: true }])
  const second = computer.processes[1] as FakeProcess
  second.emit({ kind: "exit", code: 0, signal: null })
  await until(() => sessions.views().length === 0)
  await sessions.shutdown()
})

test("a fault on an unknown process name anchors on the names that stand", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const origin = Address.parse(`sha256:${"d".repeat(63)}8`)
  const live = sessions.name(origin, 0)
  await sessions.open(live, { kind: "command", command: "shell" })
  sessions.commit(live)
  const tool = new StdinTool(sessions, volatileMemory())
  const mistyped = `process:${"d".repeat(62)}e8:0`
  await assert.rejects(tool.invoke({ process: mistyped, text: "x" }), new RegExp(`no live process named ${mistyped}; live processes: ${live}`))
  await sessions.shutdown()
})

test("THE UNPUBLISHED ADDRESS is stated where it appears: an owned session's loopback URL without a route names the publication road; a routed one is concealed and says nothing", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"d".repeat(63)}5`)
  const unrouted = sessions.name(origin, 0)
  await sessions.open(unrouted, { kind: "command", command: "node server.cjs", wake: true })
  sessions.commit(unrouted)
  const first = computer.processes[0] as FakeProcess
  first.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"type":"server-started","url":"http://localhost:63817/?key=abc"}\n') })
  await until(() => notices.length === 1)
  const spoken = notices[0]?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("") ?? ""
  assert.match(spoken, /http:\/\/localhost:63817\/\?key=abc/)
  assert.match(spoken, /not a published route: no live view opens from it/)
  assert.match(spoken, /spawn\.route\.url declares a fixed endpoint the machine probes until it answers/)
  assert.match(spoken, /spawn\.route\.from selects a dynamic one/)

  const routed = sessions.name(origin, 1)
  await sessions.open(routed, { kind: "command", command: "node server.cjs", wake: true, route: { from: "/url", title: "panel" } })
  sessions.commit(routed)
  const second = computer.processes[1] as FakeProcess
  second.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"type":"server-started","url":"http://localhost:63818/?key=abcdefabcdefabcdef"}\n') })
  await until(() => notices.length >= 2)
  const published = notices[1]?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("") ?? ""
  assert.match(published, /live route published: "panel"/)
  assert.doesNotMatch(published, /not a published route|localhost:63818/)
  await sessions.shutdown()
})

test("THE CONCEALMENT is one law over every observation: a command's output that echoes the live endpoint reads as the marker, as the stream does", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const origin = Address.parse(`sha256:${"d".repeat(63)}4`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "viewer", route: { from: "/url" } })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"type":"server-started","port":7319,"url":"http://localhost:7319/?key=0123456789abcdef0123456789abcdef"}\n') })
  await until(() => sessions.route(process) !== undefined)
  // the model reads the program's own token file with bash (a live tape did): the observation enters concealed
  const spawn = new SpawnTool({ memory, sessions })
  const bash = new BashTool({ memory, sessions }, spawn)
  const pending = bash.invoke({ command: "cat /tmp/state/server-info" })
  await until(() => computer.processes.length === 2)
  const shell = computer.processes[1] as FakeProcess
  shell.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"url":"http://localhost:7319/?key=0123456789abcdef0123456789abcdef","port":7319}\nlistening on http://127.0.0.1:7319\nkey=0123456789abcdef0123456789abcdef\n') })
  shell.emit({ kind: "exit", code: 0, signal: null })
  const observed = await pending
  const text = observed.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.doesNotMatch(text, /localhost:7319|127\.0\.0\.1:7319|0123456789abcdef/)
  assert.match(text, /"url":"\[live route address — held only by the process registry\]"/)
  assert.match(text, /listening on \[live route address/)
  assert.match(text, /key=\[live route address/)
  assert.match(text, /"port":7319/)
  // death forgets the route, and with it the concealment
  external.emit({ kind: "exit", code: 0, signal: null })
  await until(() => sessions.route(process) === undefined)
  assert.equal(sessions.conceal("http://localhost:7319/"), "http://localhost:7319/")
  await sessions.shutdown()
})

test("a stdout route declaration publishes one process-owned route: the record keeps a marker, refusal states itself, withdrawal and death forget it", async (t) => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  t.after(() => sessions.shutdown().catch(() => undefined))
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"d".repeat(64)}`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "viewer" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  const spoken = (): string => notices.flatMap((notice) => notice.content.flatMap((part) => part.kind === "text" ? [part.text] : [])).join("\n")

  // a foreign origin is refused OUT LOUD; nothing registers
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"route":{"url":"https://example.com/x","title":"evil"}}\n') })
  await until(() => notices.length === 1)
  assert.equal(sessions.views().length, 0)
  assert.equal(sessions.route(process), undefined)
  assert.match(spoken(), /route declaration refused: route_origin_invalid/)

  // a loopback declaration publishes; the address lives in the registry alone
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('serving\n{"route":{"url":"http://127.0.0.1:7311/","title":"terminal"}}\n') })
  await until(() => sessions.route(process) !== undefined)
  assert.deepEqual({ ...sessions.route(process), presentable: undefined }, { process, target: "http://127.0.0.1:7311/", title: "terminal", raise: true, presentable: undefined })
  assert.deepEqual(sessions.views(), []) // a tab waits for a presentable answer
  assert.match(spoken(), /live route published: "terminal"/)
  assert.doesNotMatch(spoken(), /7311/)

  // null withdraws; death would forget likewise
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"route":null}\n') })
  await until(() => sessions.route(process) === undefined)
  assert.match(spoken(), /live route withdrawn/)

  external.emit({ kind: "stdout", bytes: new TextEncoder().encode('{"route":{"url":"http://localhost:7311/","title":"again"}}\n') })
  await until(() => sessions.route(process) !== undefined)
  external.emit({ kind: "exit", code: 0, signal: null })
  await until(() => sessions.route(process) === undefined)
  assert.equal(sessions.views().length, 0)
  await sessions.shutdown()
})



test("the tool key gate is the schema itself: spawn admits every schema key (wake included) and a refusal names the foreign key with the lawful set", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const spawnTool = new SpawnTool({ memory, sessions })
  const invocation = { output: Address.parse(`sha256:${"e".repeat(64)}`), at: 0, tool: "spawn", args: null, references: new Map<string, Address>() }

  const content = await spawnTool.invoke({ command: "fixture", wake: true, route: { from: "/url", title: "service", raise: false } }, undefined, invocation)
  const receipt = content[0]
  assert.ok(receipt?.kind === "json" && typeof receipt.value === "object" && receipt.value !== null && !Array.isArray(receipt.value))
  const record = receipt.value as Readonly<{ ok: boolean; launch: Readonly<{ wake?: boolean; route?: Json }> }>
  assert.equal(record.ok, true)
  // the policy rides the recorded launch
  assert.equal(record.launch.wake, true)
  assert.deepEqual(record.launch.route, { from: "/url", title: "service", raise: false })

  await assert.rejects(
    spawnTool.invoke({ command: "fixture", route: { from: "url" } }, undefined, { ...invocation, at: 1 }),
    /RFC 6901/,
  )
  await assert.rejects(
    spawnTool.invoke({ command: "fixture", pane: { title: "pane" }, route: { from: "/url", title: "site" } }, undefined, { ...invocation, at: 2 }),
    /cannot present both/,
  )
  await assert.rejects(
    spawnTool.invoke({ command: "fixture", view: { title: "legacy" } }, undefined, { ...invocation, at: 3 }),
    /spawn does not take "view"/,
  )

  await assert.rejects(
    spawnTool.invoke({ command: "fixture", bogus: 1 }, undefined, { ...invocation, at: 4 }),
    /spawn does not take "bogus" — its arguments are exactly .*wake/,
  )
  spawnTool.abandoned(invocation)
  await sessions.shutdown()
})

test("THE PROGRAM IN THE LINE: a marked label in a spawn line is the program materialized at that word, its arguments shell words beside it, the record keeping the canonical token and the typed edge", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const programBytes = new TextEncoder().encode("#!/bin/sh\nprintf ready")
  const program = Payload.fromBytes(memory, programBytes, "application/octet-stream", "world").descriptor
  const output = Address.parse(`sha256:${"8".repeat(64)}`)
  const command = "#shared-browser --url 'http://127.0.0.1:7317/?q=a b'"
  const invocation = { output, at: 0, tool: "spawn", args: { command }, references: new Map([["#shared-browser", program]]) }
  const tool = new SpawnTool({ memory, sessions })

  const content = await tool.invoke({ command }, undefined, invocation)
  const token = programToken(program)
  assert.deepEqual(computer.launches[0], { kind: "command", command: `${token} --url 'http://127.0.0.1:7317/?q=a b'`, programs: [{ token, bytes: programBytes }] })
  assert.deepEqual(content[0]?.kind === "json" ? content[0].value : undefined, {
    ok: true,
    process: sessions.name(output, 0),
    state: "running",
    launch: { kind: "command", command: `${token} --url 'http://127.0.0.1:7317/?q=a b'` },
  })
  // the program's bytes are the receipt's own typed edge: revival finds them by the token
  assert.ok(content.some((part) => part.kind === "block" && part.block.equals(program)))
  // no argument vector rides beside the line: the schema gate names the lawful keys
  await assert.rejects(tool.invoke({ command: "python3 app.py", args: ["app.py"] }, undefined, { ...invocation, at: 1 }), /spawn does not take "args"/)
  // a word that addresses no bytes is refused by name
  const note = memory.append(BlockDraft.data([{ kind: "json", value: { not: "text" } }], "world"))
  await assert.rejects(tool.invoke({ command: "#note --flag" }, undefined, { ...invocation, at: 2, references: new Map([["#note", note]]) }), /#note addresses no bytes or text/)
  tool.committed(invocation)
  await sessions.shutdown()
})


test("a command the shell would run as nothing is refused before launch, on spawn and bash alike", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const output = Address.parse(`sha256:${"7".repeat(64)}`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const spawn = new SpawnTool({ memory, sessions })
  const bash = new BashTool({ memory, sessions }, spawn)

  // a label spelled as an address, a visible address with arguments glued on, a comment-only text
  for (const command of ["#shared-browser", `#${"c".repeat(12)} --title tmux`, "# only a comment\n  \n#!/bin/sh"]) {
    await assert.rejects(
      spawn.invoke({ command }, undefined, invocation),
      /command runs nothing: the shell reads every line of .* as a comment\. A program stands in the line by its visible label under the local mark or its written # address; a bare label is shell text/,
    )
    await assert.rejects(bash.invoke({ command }, undefined, invocation), /command runs nothing/)
  }
  assert.equal(computer.launches.length, 0)

  // a shebang-led script is shell text: its executable line runs
  await spawn.invoke({ command: "#!/bin/sh\nprintf ready" }, undefined, invocation)
  assert.deepEqual(computer.launches[0], { kind: "command", command: "#!/bin/sh\nprintf ready" })
  spawn.committed(invocation)
  await sessions.shutdown()
})

test("a published route's receipt carries the upstream's own answer to the machine's one GET", async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    response.end("<h1>ready</h1>")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 2_000 })
  // a failed assertion must not leave the server and sessions open: an
  // open handle once held this file for the runner's whole wall
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"b".repeat(63)}c`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "site" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess

  external.emit({ kind: "stdout", bytes: new TextEncoder().encode(`{"route":{"url":"http://127.0.0.1:${address.port}/","title":"site"}}\n`) })
  await until(() => notices.some((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string }).event === "route")))
  const evidence = notices.find((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string }).event === "route"))
  const status = evidence?.content[0]?.kind === "json" ? evidence.content[0].value as Record<string, unknown> : undefined
  assert.equal(status?.["title"], "site")
  assert.equal(status?.["door"], `/route/${encodeURIComponent(process)}/`)
  assert.deepEqual({ ...(status?.["upstream"] as Record<string, unknown>), ms: 0 }, { status: 200, mediaType: "text/html; charset=utf-8", bytes: 14, ms: 0 })
  const spoken = evidence?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("") ?? ""
  assert.match(spoken, /^\[live route "site" at \/route\/process%3A[^\]]* — upstream answered 200 text\/html; charset=utf-8, 14 bytes in \d+ ms; the glass raises its live tab: the operator sees this page now, and no surface declaration, browser, fetch, screenshot or further act presents it better\]\n$/)
  assert.doesNotMatch(spoken, new RegExp(String(address.port)))
  // the observation policy governs the evidence like any event: quiet under never
  assert.equal(evidence?.wake, false)

  // under every, the route event wakes the machine — a model that published
  // and halted to wait for the upstream's answer meets it
  const eager = sessions.name(origin, 1)
  await sessions.open(eager, { kind: "command", command: "site", wake: true })
  sessions.commit(eager)
  const external2 = computer.processes[1] as FakeProcess
  external2.emit({ kind: "stdout", bytes: new TextEncoder().encode(`{"route":{"url":"http://127.0.0.1:${address.port}/","title":"eager"}}\n`) })
  await until(() => notices.some((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string; process?: string }).event === "route" && (part.value as { process?: string }).process === eager)))
  const woke = notices.find((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string; process?: string }).event === "route" && (part.value as { process?: string }).process === eager))
  assert.equal(woke?.wake, true)
  await sessions.shutdown()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

test("the composition lends its node_modules to the programs area as one symlink, so a program buys libraries instead of hand-rolling protocols", () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-lend-"))
  const programs = join(workspace, "programs")
  const modules = join(workspace, "modules")
  mkdirSync(modules, { recursive: true })
  new HostComputer({ root: workspace, programs, modules, environment: {}, isolated: false, terminationGraceMs: 50 })
  assert.equal(readlinkSync(join(programs, "node_modules")), modules)
  // idempotent: a second composition keeps the standing correct link
  new HostComputer({ root: workspace, programs, modules, environment: {}, isolated: false, terminationGraceMs: 50 })
  assert.equal(readlinkSync(join(programs, "node_modules")), modules)
  rmSync(workspace, { recursive: true, force: true })
})

test("an awaited stdin carries the observed prefix through the first selected event in its own result, and nothing arrives twice", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"a".repeat(63)}b`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "shell" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess

  const pending = sessions.writeAwaiting(process, new TextEncoder().encode("date\n"), "stdout", 200)
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode("warn\n") })
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("$ date\nFri\n") })
  const awaited = await pending
  assert.equal(awaited.outcome, "event")
  assert.equal(awaited.selected, true)
  // the prefix THROUGH the match: the stray stderr rides too, in order
  const spoken = awaited.content.flatMap((part) => part.kind === "text" ? [part.text] : [])
  assert.deepEqual(spoken, ["warn\n", "$ date\nFri\n"])
  // consumed events never arrive again as process notices
  await wait(10)
  assert.equal(notices.length, 0)

  // a later event flows on the ordinary road
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("later\n") })
  await until(() => notices.length === 1)
  await sessions.shutdown()
})

test("an awaited stdin timeout loses nothing: held events release onto the ordinary road in order", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"a".repeat(63)}c`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "shell" })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess

  const pending = sessions.writeAwaiting(process, new TextEncoder().encode("slow\n"), "exit", 30)
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("still working\n") })
  const awaited = await pending
  assert.equal(awaited.outcome, "timeout")
  assert.deepEqual(awaited.content, [])
  // the held stdout was released, in order, with its sequence number
  await until(() => notices.length === 1)
  const lead = notices[0]?.content[0]
  assert.ok(lead?.kind === "json" && typeof lead.value === "object" && lead.value !== null && !Array.isArray(lead.value))
  assert.equal((lead.value as Readonly<Record<string, unknown>>)["sequence"], 0)
  // only one awaited write at a time
  const both = sessions.writeAwaiting(process, new TextEncoder().encode("a\n"), "stdout", 100)
  await assert.rejects(sessions.writeAwaiting(process, new TextEncoder().encode("b\n"), "stdout", 100), /one awaited stdin at a time/)
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode("ok\n") })
  await both
  await sessions.shutdown()
})

/** One loopback port the kernel hands out and gives back: a server can be
 * started on it later, after a probe has already been refused there. */
const freePort = async (): Promise<number> => {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const address = probe.address()
  assert.ok(address !== null && typeof address === "object")
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return address.port
}

const listen = async (port: number): Promise<ReturnType<typeof createServer>> => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    response.end("<h1>ready</h1>")
  })
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve))
  return server
}

const routeEvents = (notices: readonly SessionNotice[]): number => notices.filter((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string }).event === "route")).length

test("THE DECLARED ENDPOINT is probed until it answers: the route stands from the first answer, never from the spawn's intent, and the awaited receipt carries the evidence once", { timeout: 10_000 }, async (t) => {
  const port = await freePort()
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 500 })
  let server: ReturnType<typeof createServer> | undefined
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    if (server !== undefined) await new Promise<void>((resolve) => server?.close(() => resolve()))
  })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"e".repeat(63)}1`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })
  // the model's prior: await stdout — a routed spawn's wait admits the route's standing
  const pending = tool.invoke({ command: "python3 app.py", waitFor: "stdout", timeoutMs: 8_000, route: { url: `http://127.0.0.1:${port}/`, title: "app" } }, undefined, invocation)
  await wait(150)
  // refused probes publish nothing: no row, no view, no dead tab
  assert.equal(sessions.route(sessions.name(output, 0)), undefined)
  assert.deepEqual(sessions.views(), [])
  server = await listen(port)
  const content = await pending
  const receipt = content[0]?.kind === "json" ? content[0].value as Record<string, unknown> : undefined
  assert.equal(receipt?.["route"], "published")
  assert.equal(receipt?.["state"], "running")
  assert.equal(receipt?.["outcome"], undefined)
  assert.deepEqual(receipt?.["launch"], { kind: "command", command: "python3 app.py", route: { url: `http://127.0.0.1:${port}/`, title: "app" } })
  const evidence = content.find((part) => part.kind === "json" && (part.value as { event?: string }).event === "route")
  assert.ok(evidence !== undefined && evidence.kind === "json")
  const status = evidence.value as Record<string, unknown>
  assert.equal(status["door"], `/route/${encodeURIComponent(sessions.name(output, 0))}/`)
  assert.deepEqual({ ...(status["upstream"] as Record<string, unknown>), ms: 0 }, { status: 200, mediaType: "text/html; charset=utf-8", bytes: 14, ms: 0 })
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /^\[live route "app" at \/route\/process%3A[^\]]* — upstream answered 200 text\/html; charset=utf-8, 14 bytes in \d+ ms; the glass raises its live tab/)
  assert.doesNotMatch(spoken, /not published/)
  assert.deepEqual(sessions.views(), [{ kind: "route", process: sessions.name(output, 0), title: "app", raise: true }])
  // consumed by the receipt, the evidence never arrives again as an input
  tool.committed(invocation)
  await wait(100)
  assert.equal(routeEvents(notices), 0)
})

test("an awaited stdout line that publishes the route carries the upstream's answer in the same receipt, and nothing arrives twice", { timeout: 10_000 }, async (t) => {
  const server = await listen(0)
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 2_000 })
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"e".repeat(63)}2`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })
  const pending = tool.invoke({ command: "npx launcher", waitFor: "stdout", timeoutMs: 8_000, route: { from: "/url", title: "panel" } }, undefined, invocation)
  await until(() => computer.processes.length === 1)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode(`{"type":"server-started","url":"http://127.0.0.1:${address.port}/"}\n`) })
  const content = await pending
  const receipt = content[0]?.kind === "json" ? content[0].value as Record<string, unknown> : undefined
  assert.equal(receipt?.["route"], "published")
  assert.equal(receipt?.["outcome"], undefined)
  const events = content.flatMap((part) => part.kind === "json" && typeof (part.value as { event?: unknown }).event === "string" ? [(part.value as { event: string }).event] : [])
  assert.deepEqual(events, ["stdout", "route"])
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /"url":"\[live route address/)
  assert.match(spoken, /live route published: "panel" at \/route\/process%3A[^\]]* — \[live route address — held only by the process registry\]; the machine probes the upstream and its answer is the route event\]/)
  assert.match(spoken, /upstream answered 200 text\/html; charset=utf-8, 14 bytes in \d+ ms; the glass raises its live tab/)
  assert.doesNotMatch(spoken, new RegExp(String(address.port)))
  tool.committed(invocation)
  await wait(100)
  assert.equal(routeEvents(notices), 0)
})

test("a declared endpoint that answers nothing within the wall is unpublished on the receipt, the machine keeps probing, and the answer arrives as the route event", { timeout: 10_000 }, async (t) => {
  const port = await freePort()
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 500 })
  let server: ReturnType<typeof createServer> | undefined
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    if (server !== undefined) await new Promise<void>((resolve) => server?.close(() => resolve()))
  })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const output = Address.parse(`sha256:${"e".repeat(63)}3`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })
  const content = await tool.invoke({ command: "slow-server", waitFor: "stdout", timeoutMs: 60, wake: true, route: { url: `http://127.0.0.1:${port}/`, title: "slow" } }, undefined, invocation)
  const receipt = content[0]?.kind === "json" ? content[0].value as Record<string, unknown> : undefined
  assert.equal(receipt?.["outcome"], "timeout")
  assert.equal(receipt?.["route"], "unpublished")
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /^\[the route is not published and the glass raises no tab — the declared endpoint has not answered within 60 ms: the server has not bound its port, or listens elsewhere than route\.url says; the process keeps running, and the route publishes when the upstream answers — the machine keeps probing\]\n$/)
  tool.committed(invocation)
  server = await listen(port)
  const process = sessions.name(output, 0)
  for (let attempt = 0; attempt < 300 && sessions.route(process) === undefined; attempt += 1) await wait(20)
  assert.deepEqual(sessions.views(), [{ kind: "route", process, title: "slow", raise: true }])
  await until(() => routeEvents(notices) === 1)
  const woke = notices.find((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string }).event === "route"))
  assert.equal(woke?.wake, true)
})

test("revival re-probes a recorded declared endpoint, and the probe ends with the process", { timeout: 10_000 }, async (t) => {
  const server = await listen(0)
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const tag = memory.append(BlockDraft.data([], "world"))
  const output = memory.append(BlockDraft.output({ status: "completed", items: [{ kind: "call", tool: "spawn", args: { command: "server" } }] }, tag))
  const process = `process:${output.digest}:0`
  const receipt = memory.append(BlockDraft.result(output, [{
    kind: "json",
    value: { ok: true, process, state: "running", launch: { kind: "command", command: "server", route: { url: `http://127.0.0.1:${address.port}/`, title: "service" } } },
  }]))
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 500 })
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  sessions.connect(() => undefined)
  const recorded = memory.get(receipt)
  assert.ok(recorded !== undefined)
  sessions.restore([recorded])
  await until(() => sessions.route(process) !== undefined)
  assert.deepEqual(sessions.route(process), { process, target: `http://127.0.0.1:${address.port}/`, title: "service", raise: true, declared: true, presentable: true })
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "exit", code: 0, signal: null })
  await until(() => sessions.route(process) === undefined)
  assert.deepEqual(sessions.views(), [])
})

test("a route names exactly one endpoint, and a declared endpoint is refused before launch unless it is loopback", async () => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  sessions.connect(() => undefined)
  const tool = new SpawnTool({ sessions, memory })
  const invocation = { output: Address.parse(`sha256:${"e".repeat(63)}4`), at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  await assert.rejects(tool.invoke({ command: "server", route: { from: "/url", url: "http://127.0.0.1:1/" } }, undefined, invocation), /route names exactly one endpoint/)
  await assert.rejects(tool.invoke({ command: "server", route: { title: "x" } }, undefined, invocation), /route names exactly one endpoint/)
  await assert.rejects(tool.invoke({ command: "server", route: { url: "https://example.com/" } }, undefined, invocation), /route\.url must be an absolute loopback http\(s\) URL/)
  assert.equal(computer.processes.length, 0)
  await sessions.shutdown()
})

test("THE ROUTED WAIT RUNS TO THE ROUTE'S STANDING: a banner before the bind, or a line before the readiness line, is observed prefix and the receipt still carries the evidence", { timeout: 10_000 }, async (t) => {
  const port = await freePort()
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 500 })
  let server: ReturnType<typeof createServer> | undefined
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    if (server !== undefined) await new Promise<void>((resolve) => server?.close(() => resolve()))
  })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const tool = new SpawnTool({ sessions, memory })

  // a declared endpoint: the server announces itself in prose, then binds
  const output = Address.parse(`sha256:${"e".repeat(63)}5`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const pending = tool.invoke({ command: "flask run", waitFor: "stdout", timeoutMs: 8_000, route: { url: `http://127.0.0.1:${port}/`, title: "flask" } }, undefined, invocation)
  await until(() => computer.processes.length === 1)
  const external = computer.processes[0] as FakeProcess
  external.emit({ kind: "stdout", bytes: new TextEncoder().encode(` * Running on http://127.0.0.1:${port}/\n`) })
  await wait(150)
  server = await listen(port)
  const content = await pending
  const receipt = content[0]?.kind === "json" ? content[0].value as Record<string, unknown> : undefined
  assert.equal(receipt?.["route"], "published")
  assert.equal(receipt?.["outcome"], undefined)
  const events = content.flatMap((part) => part.kind === "json" && typeof (part.value as { event?: unknown }).event === "string" ? [(part.value as { event: string }).event] : [])
  assert.deepEqual(events, ["stdout", "route"])
  // the declared endpoint is the launch's own word: its address in the
  // stream is neither an unpublished address nor a private spelling
  const spokenBanner = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spokenBanner, new RegExp(`Running on http://127\\.0\\.0\\.1:${port}/`))
  assert.doesNotMatch(spokenBanner, /not a published route|live route address — held/)
  assert.equal(sessions.conceal(`http://127.0.0.1:${port}/`), `http://127.0.0.1:${port}/`)
  tool.committed(invocation)

  // a selected endpoint: the launcher logs a line, then prints its readiness line
  const later = { output, at: 1, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const pending2 = tool.invoke({ command: "npx launcher", waitFor: "stdout", timeoutMs: 8_000, route: { from: "/url", title: "panel" } }, undefined, later)
  await until(() => computer.processes.length === 2)
  const launcher = computer.processes[1] as FakeProcess
  launcher.emit({ kind: "stdout", bytes: new TextEncoder().encode("starting\n") })
  await wait(50)
  launcher.emit({ kind: "stdout", bytes: new TextEncoder().encode(`{"url":"http://127.0.0.1:${port}/"}\n`) })
  const content2 = await pending2
  const receipt2 = content2[0]?.kind === "json" ? content2[0].value as Record<string, unknown> : undefined
  assert.equal(receipt2?.["route"], "published")
  const events2 = content2.flatMap((part) => part.kind === "json" && typeof (part.value as { event?: unknown }).event === "string" ? [(part.value as { event: string }).event] : [])
  assert.deepEqual(events2, ["stdout", "stdout", "route"])
  tool.committed(later)
  await wait(100)
  assert.equal(routeEvents(notices), 0)

  // a selected endpoint whose line never comes: the wall passes with the frames as prefix, and the receipt names the missing line
  const never = { output, at: 2, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const pending3 = tool.invoke({ command: "npx chatty", waitFor: "stdout", timeoutMs: 120, route: { from: "/url", title: "chatty" } }, undefined, never)
  await until(() => computer.processes.length === 3)
  const chatty = computer.processes[2] as FakeProcess
  chatty.emit({ kind: "stdout", bytes: new TextEncoder().encode("still starting\n") })
  const content3 = await pending3
  const receipt3 = content3[0]?.kind === "json" ? content3[0].value as Record<string, unknown> : undefined
  assert.equal(receipt3?.["outcome"], "timeout")
  assert.equal(receipt3?.["route"], "unpublished")
  const spoken3 = content3.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken3, /still starting/)
  assert.match(spoken3, /no complete JSON line on stdout has yet carried a loopback http\(s\) URL at \/url; the process keeps running, and the route publishes when the selected line arrives/)
  tool.committed(never)
})

test("THE BODY AS RECEIVED: a 200 whose body never came is stated as empty on the receipt, byte for declared byte, and named blank", { timeout: 10_000 }, async (t) => {
  // the live model's server: headers with a length, and the bytes returned to nobody
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-length": "10070" })
    response.flushHeaders()
    setTimeout(() => response.socket?.end(), 20)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const lines: string[] = []
  const log = { trace: (m: string) => lines.push(`trace ${m}`), info: (m: string) => lines.push(`info ${m}`), warn: (m: string) => lines.push(`warn ${m}`), fault: (m: string) => lines.push(`fault ${m}`) }
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 2_000, log })
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  sessions.connect(() => undefined)
  const output = Address.parse(`sha256:${"e".repeat(63)}6`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })
  const content = await tool.invoke({ command: "python3 dashboard.py", waitFor: "stdout", timeoutMs: 8_000, route: { url: `http://127.0.0.1:${address.port}/`, title: "ps" } }, undefined, invocation)
  const evidence = content.find((part) => part.kind === "json" && (part.value as { event?: string }).event === "route")
  assert.ok(evidence !== undefined && evidence.kind === "json")
  const upstream = (evidence.value as { upstream: Record<string, unknown> }).upstream
  assert.equal(upstream["status"], 200)
  assert.equal(upstream["bytes"], 0)
  assert.equal(upstream["declared"], 10070)
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /upstream answered 200 text\/html; charset=utf-8, 0 of 10070 declared bytes in \d+ ms — an empty body renders blank/)
  tool.committed(invocation)
  // the session channel accounts for the road: opened, waited, declared, probed, published, settled
  for (const expected of ["info session_opened", "info route_declared", "info session_wait", "trace route_probe", "info route_published", "trace session_event", "info session_wait_settled"]) {
    assert.ok(lines.includes(expected), `${expected} in ${lines.join(", ")}`)
  }
})

test("THE PRESENTABLE ANSWER: a titled route on a 404 stands as transport, raises no tab, and the tab rises on the first 2xx; an API-only route owes no tab", { timeout: 10_000 }, async (t) => {
  let ready = false
  const server = createServer((request, response) => {
    if (request.url === "/api") {
      response.writeHead(404, { "content-type": "text/plain" })
      response.end("nothing at /")
      return
    }
    response.writeHead(ready ? 200 : 404, { "content-type": "text/html; charset=utf-8" })
    response.end(ready ? "<h1>ready</h1>" : "<h1>not found</h1>")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 500 })
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const tool = new SpawnTool({ sessions, memory })

  const output = Address.parse(`sha256:${"e".repeat(63)}7`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const content = await tool.invoke({ command: "python3 app.py", waitFor: "stdout", timeoutMs: 8_000, wake: true, route: { url: `http://127.0.0.1:${address.port}/`, title: "app" } }, undefined, invocation)
  const receipt = content[0]?.kind === "json" ? content[0].value as Record<string, unknown> : undefined
  assert.equal(receipt?.["route"], "published")
  assert.equal(receipt?.["view"], "waiting")
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /upstream answered 404 text\/html; charset=utf-8, \d+ bytes in \d+ ms; not a presentable page, so the glass raises no tab yet; the machine keeps probing, and the tab rises on the first 2xx or 3xx answer/)
  const process = sessions.name(output, 0)
  assert.equal(sessions.route(process)?.presentable, false)
  assert.deepEqual(sessions.views(), [])
  tool.committed(invocation)

  // the page arrives: the tab rises, and the moment is a second route event
  ready = true
  for (let attempt = 0; attempt < 300 && sessions.views().length === 0; attempt += 1) await wait(20)
  assert.deepEqual(sessions.views(), [{ kind: "route", process, title: "app", raise: true }])
  await until(() => routeEvents(notices) === 1)
  const raised = notices.find((notice) => notice.content.some((part) => part.kind === "json" && (part.value as { event?: string }).event === "route"))
  const status = raised?.content[0]?.kind === "json" ? raised.content[0].value as Record<string, unknown> : undefined
  assert.equal(status?.["view"], "raised")
  assert.match(raised?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("") ?? "", /upstream answered 200 .*; the glass raises its live tab/)

  // an API-only route stands on its first answer, 404 included, and its watch ends there
  const api = { output, at: 1, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const apiContent = await tool.invoke({ command: "python3 api.py", waitFor: "stdout", timeoutMs: 8_000, wake: true, route: { url: `http://127.0.0.1:${address.port}/api` } }, undefined, api)
  const apiReceipt = apiContent[0]?.kind === "json" ? apiContent[0].value as Record<string, unknown> : undefined
  assert.equal(apiReceipt?.["route"], "published")
  assert.equal(apiReceipt?.["view"], undefined)
  assert.match(apiContent.flatMap((part) => part.kind === "text" ? [part.text] : []).join(""), /upstream answered 404 text\/plain, \d+ bytes in \d+ ms; the route proxies it; an API-only route owes no tab/)
  tool.committed(api)
  await wait(300)
  assert.equal(routeEvents(notices), 1)
})

test("THE DOCUMENT'S OWN NAME: an HTML answer's title rides the route evidence, so a listing stood on as the page names itself", { timeout: 10_000 }, async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    response.end("<html><head>\n<title>  Index of &lt;/.&gt;\n </title></head><body><h1>Index of /.</h1><ul><li><a href=\"/index.html\">index.html</a></li></ul></body></html>")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5, routeProbeMs: 2_000 })
  t.after(async () => {
    await sessions.shutdown().catch(() => undefined)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  sessions.connect(() => undefined)
  const output = Address.parse(`sha256:${"e".repeat(63)}8`)
  const invocation = { output, at: 0, tool: "spawn", args: {}, references: new Map<string, Address>() }
  const tool = new SpawnTool({ sessions, memory })
  const content = await tool.invoke({ command: "python3 -u server.py", waitFor: "stdout", timeoutMs: 8_000, route: { url: `http://127.0.0.1:${address.port}/`, title: "ps dashboard" } }, undefined, invocation)
  const evidence = content.find((part) => part.kind === "json" && (part.value as { event?: string }).event === "route")
  assert.ok(evidence !== undefined && evidence.kind === "json")
  assert.equal((evidence.value as { upstream: { title?: string } }).upstream.title, "Index of </.>")
  const spoken = content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /upstream answered 200 text\/html; charset=utf-8, \d+ bytes, titled “Index of <\/\.>” in \d+ ms; the glass raises its live tab/)
  tool.committed(invocation)
})

test("THE METERED LINE: a run of identical lines is one line and a count in the stream projection, across the frames the hold coalesced, with the bytes that came on the receipt", async (t) => {
  const computer = new FakeComputer()
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  t.after(() => sessions.shutdown().catch(() => undefined))
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"e".repeat(63)}9`)
  const process = sessions.name(origin, 0)
  await sessions.open(process, { kind: "command", command: "python3 server.py", wake: true })
  sessions.commit(process)
  const external = computer.processes[0] as FakeProcess
  const poll = '[127.0.0.1] "GET /api HTTP/1.1" 200 -\n'
  external.emit({ kind: "stderr", bytes: new TextEncoder().encode(`listening on :8765\n${poll}${poll}${poll}${poll}\n\nready\n`) })
  await until(() => notices.length === 1)
  const first = notices[0]
  assert.ok(first !== undefined)
  const spoken = first.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.equal(spoken, `listening on :8765\n${poll}[the same line 3 more times]\n\n\nready\n`)
  const receipt = first.content[0]
  assert.ok(receipt?.kind === "json")
  assert.equal((receipt.value as { bytes: number }).bytes, new TextEncoder().encode(`listening on :8765\n${poll}${poll}${poll}${poll}\n\nready\n`).length)

  // under a quiet policy the hold coalesces the polls, and the pull meters the run it releases
  const quiet = sessions.name(origin, 1)
  await sessions.open(quiet, { kind: "command", command: "python3 server.py" })
  sessions.commit(quiet)
  const server = computer.processes[1] as FakeProcess
  for (let n = 0; n < 5; n += 1) server.emit({ kind: "stderr", bytes: new TextEncoder().encode(poll) })
  await wait(50)
  const pulled = await sessions.writeAwaiting(quiet, new Uint8Array(), "stderr", 200)
  assert.equal(pulled.outcome, "event")
  assert.equal(pulled.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join(""), `${poll}[the same line 4 more times]\n`)
})
