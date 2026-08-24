import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { test } from "node:test"
import { HostComputer } from "../adapters/host-computer.ts"
import { Address } from "../memory/address.ts"
import { BlockDraft } from "../memory/block.ts"
import { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { ComputerTool } from "../world/computer.ts"
import type { Computer as ComputerPort, ComputerEvent, ComputerLaunch, ComputerProcess } from "../world/computer.ts"
import { ComputerSessions } from "../world/process.ts"
import type { SessionNotice } from "../world/process.ts"

class FakeProcess implements ComputerProcess {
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

  spawn(_launch: ComputerLaunch): Promise<ComputerProcess> {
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
  const memory = Memory.volatile()
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))
  const origin = Address.parse(`sha256:${"a".repeat(64)}`)
  const process = sessions.name(origin, 2)

  assert.equal(process, `process:${"a".repeat(64)}:2`)
  await sessions.open(process, { kind: "command", command: "fixture" })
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
  assert.equal(await sessions.stop(process), "gone")
  await assert.rejects(sessions.stop("process:unknown:0"), /no process named/)
  await sessions.shutdown()
})

test("only a durably suspended session revives, stays quiet, and continues its event sequence", async () => {
  const computer = new FakeComputer()
  const memory = Memory.volatile()
  const tag = memory.append(BlockDraft.data([], "world"))
  const output = memory.append(BlockDraft.output({ stop: "halt", content: [], call: { tool: "spawn", args: { command: "fixture" } } }, { head: tag, base: tag, tag }))
  const process = `process:${output.digest}:0`
  const result = memory.append(BlockDraft.result(output, tag, [{ kind: "json", value: { ok: true, process, state: "running", launch: { kind: "command", command: "fixture" } } }]))
  const suspended = memory.append(BlockDraft.input([{ kind: "json", value: { process, sequence: 7, event: "suspended" } }], tag, result, "process"))
  const blocks = [output, result, suspended].map((address) => memory.read(address)).filter((block) => block !== undefined)
  const sessions = new ComputerSessions({ computer, memory, launchWindowMs: 0, stopGraceMs: 5 })
  const notices: SessionNotice[] = []
  sessions.connect((notice) => notices.push(notice))

  sessions.restore(blocks)
  await until(() => notices.length === 1)
  const part = notices[0]?.content[0]
  assert.deepEqual(part, { kind: "json", value: { process, sequence: 8, event: "revived" } })
  assert.equal(notices[0]?.wake, false)
  assert.equal(sessions.live().length, 1)
  await sessions.shutdown()
})

test("the seeded MCP gateway owns one persistent stdio server and bounded clients share it", { timeout: 10_000 }, async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-mcp-"))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const memory = Memory.volatile()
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
    kind: "program",
    program: gateway,
    bytes: gatewayBytes,
    args: ["--socket", ".mcp/fixture.sock", "--", process.execPath, fixture],
  })
  sessions.commit(sessionName)
  await until(() => notices.some((notice) => notice.content.some((part) => part.kind === "text" && part.text.includes('"event":"ready"'))))

  const listed = await sessions.run({ kind: "program", program: client, bytes: clientBytes, args: [] }, {
    input: JSON.stringify({ socket: ".mcp/fixture.sock" }),
    timeoutMs: 3_000,
  })
  assert.equal(listed.exitCode, 0)
  const catalog = JSON.parse(new TextDecoder().decode(listed.stdout))
  assert.equal(catalog.tools[0].name, "echo")

  const called = await sessions.run({ kind: "program", program: client, bytes: clientBytes, args: [] }, {
    input: JSON.stringify({ socket: ".mcp/fixture.sock", tool: "echo", args: { value: "true" } }),
    timeoutMs: 3_000,
  })
  assert.equal(called.exitCode, 0)
  const result = JSON.parse(new TextDecoder().decode(called.stdout))
  assert.equal(result.content[0].text, '{"value":true}')

  const invocation = {
    output: client,
    at: 0,
    tool: "computer",
    args: {},
    addresses: new Map([["mcp-client", client]]),
  }
  const framed = await new ComputerTool({ sessions, memory }).invoke({
    program: "mcp-client",
    framing: "files",
    input: JSON.stringify({ socket: ".mcp/fixture.sock", tool: "image", args: {} }),
  }, undefined, invocation)
  const fileIndex = framed.find((part) => part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value) && "files" in part.value)
  const payloadPart = framed.find((part) => part.kind === "block")
  assert.ok(fileIndex?.kind === "json")
  assert.ok(payloadPart?.kind === "block")
  assert.deepEqual(Payload.open(memory, payloadPart.block).bytes(), new Uint8Array([1, 2, 3]))
  assert.equal(await sessions.stop(sessionName), "exit")
})
