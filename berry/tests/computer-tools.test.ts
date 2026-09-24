import { systemOf } from "../scripts/eval-value.ts"
import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync, mkdirSync, existsSync, symlinkSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { LinuxPlatform } from "../adapters/computer/host-platform.ts"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { Workspace } from "../world/workspace.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionAddress, toolDefinitionData } from "../processor/context-descriptor.ts"
import { STILL_RUNNING, INLINE_BYTES } from "../world/receipt.ts"
import { encodeJson, type Json } from "../utils/json.ts"
import type { Context, Model } from "../model.ts"
import { type Tool } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import type { Computer, ComputerEvent, ComputerProcess } from "../world/computer.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { ProcessAttachment } from "../world/process-attachment.ts"

const encoder = new TextEncoder()
const resultBytes = 1_000_000
const decoder = new TextDecoder()
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })

/** A computer whose programs are the test's own: the coreutils the survey reads with, linked, and fakes that answer
 * as a hosted container did (dev tapes 2026-09-20..23): an externally managed Python, Playwright beside the browser
 * server, Cyrillic fonts, ffmpeg. PATH names that directory alone, as the computer spells it. */
const surveyedComputer = (root: string, spelled: string): string => {
  const bin = join(root, ".bin")
  mkdirSync(bin)
  for (const tool of ["id", "cut", "sort", "wc", "head", "paste", "df", "awk", "cat"]) symlinkSync(execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(bin, tool))
  const fake = (name: string, body: string): void => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755) }
  fake("python3", `echo surveyed >> ${spelled}/.surveys\nprintf 'python\\t3.11.2\\nmanaged\\tyes\\npip\\tyes\\nvenv\\tyes\\nmodule\\tPIL\\nnomodule\\tweasyprint\\n'`)
  fake("node", "printf 'node\\tv24.13.1\\nplaywright\\t/opt/berry/node_modules/playwright\\nchromium\\t/opt/playwright/chromium-1237/chrome-linux/chrome\\n'")
  fake("fc-list", `if [ "$1" = ":lang=ru" ]; then printf 'DejaVu Sans\\nFreeSans\\n'; else printf 'DejaVu Sans\\nFreeSans\\nNoto Sans CJK JP\\n'; fi`)
  fake("ffmpeg", "exit 0")
  return `${spelled}/.bin`
}

// dev tapes 2026-09-20..23: about forty generations rediscovered the computer in every session (which weasyprint
// chromium, pip refused by PEP 668 then --break-system-packages, apt-get then sudo then whoami, fc-match for Cyrillic,
// find for /opt/playwright/chromium-1237, ffmpeg and whisper probes). The computer states its facts where exec is read.
test("exec's description states the computer's facts, surveyed from the computer itself once", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "berry-survey-")))
  try {
    const path = surveyedComputer(root, root)
    const computer = new HostComputer({ root, isolated: false, environment: { PATH: path, HOME: root, BERRY_NODE: join(path, "node") } })
    const exec = new ComputerTools(computer, resultBytes).tools.find(tool => tool.definition.name === "exec")!.definition.description
    const facts = exec.slice(exec.indexOf("This computer, as surveyed when this machine was born: "))
    assert.ok(exec.includes(`The attached command environment: Bash with pipefail on POSIX. Use $NAME for environment variables and Bash syntax. ${facts}`), "the shell's words, then the facts, once, at the end")
    assert.match(facts, /^This computer, as surveyed when this machine was born: Lines run as \S+ \(uid \d+\), (?:not root and without sudo(?:, and \/usr is read-only)?: apt-get and installs into the system are refused|root)\./)
    assert.ok(facts.includes("python3 3.11.2: pip refuses installs outside a virtual environment (externally managed, PEP 668), --user included; python3 -m venv DIR makes one, and DIR/bin/pip install NAME installs into it. Importable: PIL. Not importable: weasyprint."), facts)
    assert.ok(facts.includes("node v24.13.1; Playwright's module stands at /opt/berry/node_modules/playwright (require that path). Chromium: /opt/playwright/chromium-1237/chrome-linux/chrome."), facts)
    assert.ok(facts.includes("Fonts: 3 families; covering Cyrillic: DejaVu Sans, FreeSans."), facts)
    assert.ok(facts.includes("Programs present: ffmpeg. Absent: ffprobe, tesseract, pdftotext,"), facts)
    assert.match(facts, /Disk: the workspace is \d+ (?:MiB|GiB), \/tmp is \d+ (?:MiB|GiB)\.$/)
    assert.equal(computer.description, computer.description)
    new ComputerTools(computer, resultBytes)
    assert.equal(readFileSync(join(root, ".surveys"), "utf8"), "surveyed\n", "one survey, however often the computer is described")
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("an isolated computer is surveyed inside its sandbox", { skip: !HostComputer.isolationAvailable(), timeout: 10_000 }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "berry-survey-")))
  try {
    // PATH is spelled as the sandbox sees the workspace: outside it no /workspace stands and nothing would be found.
    // The sandbox itself is found through the same PATH, so its directory rides after.
    const path = surveyedComputer(root, "/workspace")
    const sandbox = dirname(execFileSync("/bin/sh", ["-c", "command -v bwrap"], { encoding: "utf8" }).trim())
    const computer = new HostComputer({ root, isolated: true, environment: { PATH: `${path}:${sandbox}`, BERRY_NODE: join(path, "node") } })
    assert.match(computer.description, /python3 3\.11\.2: pip refuses installs.*Programs present: [^.]*\bffmpeg\b.*Disk: the workspace is \d+/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("failed asynchronous liveness does not consume output and an exit during a look is delivered", async () => {
  let exit!: () => void
  const exited = new Promise<void>(resolve => { exit = resolve })
  let fail = true
  const process: ComputerProcess = {
    cwd: "/",
    write: async () => 0, close: async () => {}, release: () => {}, stop: async () => { exit() },
    status: async () => {
      if (fail) throw new Error("observation unavailable")
      exit()
      await exited
      return { cpuMs: 1, writtenBytes: 0 }
    },
    events: async function* () {
      yield { kind: "stdout", bytes: encoder.encode("retained output") }
      await exited
      yield { kind: "exit", code: 0, signal: null }
    },
  }
  const attachment = new ProcessAttachment(process, resultBytes)
  try {
    await assert.rejects(attachment.observe(0), /observation unavailable/)
    fail = false
    const observed = await attachment.observe(0)
    assert.equal(observed.state, "exited")
    assert.equal(observed.events.map(event => event.kind === "stdout" ? decoder.decode(event.bytes) : "").join(""), "retained output")
    assert.equal(observed.events.at(-1)?.kind, "exit")
  } finally { exit(); attachment.release() }
})

class Process implements ComputerProcess {
  readonly cwd = "/"
  readonly writes: Uint8Array[] = []
  readonly #events: ComputerEvent[] = [{ kind: "stdout", bytes: encoder.encode("ready") }]
  readonly #waiters = new Set<() => void>()
  #done = false

  write(bytes: Uint8Array): Promise<number> {
    const held = bytes.slice()
    this.writes.push(held)
    this.#push({ kind: "stdout", bytes: held })
    return Promise.resolve(held.length)
  }

  close(): Promise<void> {
    return Promise.resolve()
  }

  events(): AsyncIterable<ComputerEvent> {
    const process = this
    return (async function* () {
      while (!process.#done || process.#events.length > 0) {
        while (process.#events.length > 0) yield process.#events.shift() as ComputerEvent
        if (process.#done) return
        await new Promise<void>((resolve) => process.#waiters.add(resolve))
      }
    })()
  }

  stop(): Promise<void> {
    if (!this.#done) {
      this.#done = true
      this.#push({ kind: "exit", code: 0, signal: null })
    }
    return Promise.resolve()
  }

  release(): void {
    this.#done = true
    for (const waiter of this.#waiters) waiter()
    this.#waiters.clear()
  }

  #push(event: ComputerEvent): void {
    this.#events.push(event)
    for (const waiter of this.#waiters) waiter()
    this.#waiters.clear()
  }
}

/** The tool list is the surface: the root holds the computer's tools by the addresses of their definitions. */
const descriptor = (memory: Memory, payload: ReturnType<Memory["append"]>, held: readonly Tool[] = []) => {
  const entry = memory.append(encoder.encode(`ROOT ${reference(payload)}`), [payload])
  const edges = edgeSet([entry, ...held.map((tool) => toolDefinitionAddress(memory, tool.definition))])
  return memory.append(contextDescriptorData(
    { name: "root", description: "root", parameters: schema },
    edges.findIndex((edge) => edge.equals(entry)),
  ), edges)
}

const toolValue = (context: Context): Readonly<Record<string, unknown>> => {
  const message = context.messages.filter((held) => held.role === "tool").at(-1)
  const text = message?.content.flatMap((part) => part.kind === "text" ? [part.text] : part.mediaType === "application/json" ? [new TextDecoder().decode(part.data)] : []).join("\n") ?? ""
  return JSON.parse(text.split("\n", 1)[0] as string).result.value as Readonly<Record<string, unknown>>
}

test("spawn, stdin, and stop are independent addressed tools", async () => {
  const process = new Process()
  const launches: string[] = []
  const computer: Computer = {
    spawn: (launch) => {
      launches.push(launch.request)
      assert.equal(launch.command, "worker")
      return Promise.resolve(process)
    },
  }
  const tools = new ComputerTools(computer, 1_024)
  const source = volatileMemory()
  const payload = source.append(encoder.encode("payload"), [])
  const root = descriptor(source, payload, tools.tools)
  const names: string[] = []
  const model: Model = {
    generate: async (context) => {
      const results = context.messages.filter((message) => message.role === "tool").length
      if (results === 0) return { items: [{ kind: "call", tool: "spawn", arguments: { command: "worker", waitMs: 100 } }], finishReason: "tool" }
      const process = toolValue(context)["process"]
      if (typeof process !== "string") throw new Error("tool result omits process identity")
      if (results === 1) return { items: [{ kind: "call", tool: "stdin", arguments: { process, from: reference(payload), waitMs: 100 } }], finishReason: "tool" }
      if (results === 2) return { items: [{ kind: "call", tool: "stop", arguments: { process } }], finishReason: "tool" }
      return { items: [{ kind: "text", text: "done" }], finishReason: "stop" }
    },
  }
  const memory = volatileMemory()
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes,
    model: () => model,
    tools: tools.tools,
    observe: (event) => {
      if (event.kind === "processor.output") names.push(...event.invocations.map((invocation) => invocation.name))
    },
  })
  await machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))

  const run = await machine.run(8)

  assert.equal(run.steps, 4)
  assert.equal(machine.status, "terminal")
  assert.deepEqual(names, ["spawn", "stdin", "stop"])
  assert.equal(launches.length, 1)
  assert.match(launches[0] as string, /^[0-9a-f]{64}:0$/)
  assert.deepEqual(process.writes.map((bytes) => decoder.decode(bytes)), ["payload"])
  await tools.shutdown()
})

test("process output has one lifetime byte bound across observations", async () => {
  const process = new Process()
  const tools = new ComputerTools({ spawn: () => Promise.resolve(process) }, 5)
  const memory = volatileMemory()
  const invoke = async (name: string, args: Json): Promise<Readonly<Record<string, unknown>>> => {
    const tool = tools.tools.find((held) => held.definition.name === name)!
    const value = await tool.execute(memory, {
      request: memory.append(encoder.encode(name), []), slot: 0,
      tool: memory.append(encodeJson(tool.definition), []), argument: memory.append(encodeJson(args), []),
    })
    return JSON.parse(decoder.decode(memory.get(value)!.data())) as Readonly<Record<string, unknown>>
  }
  try {
    const started = await invoke("spawn", { command: "worker", waitMs: 100 })
    assert.equal(started["truncated"], undefined)
    const process = started["process"] as string
    const next = await invoke("stdin", { process, text: "x", waitMs: 100 })
    assert.equal(next["truncated"], true)
    assert.deepEqual(next["events"], [])
    const stopped = await invoke("stop", { process })
    assert.equal(stopped["truncated"], true)
    assert.deepEqual(stopped["events"], [{ exit: { code: 0, signal: null } }])
  } finally {
    await tools.shutdown()
  }
})

test("a mixed native batch closes with a routine receipt and a world-tool result", async () => {
  const process = new Process()
  const tools = new ComputerTools({ spawn: () => Promise.resolve(process) }, 1_024)
  const source = volatileMemory()
  const childEntry = source.append(encoder.encode("CHILD"), [])
  const childEdges = edgeSet([childEntry])
  const child = source.append(contextDescriptorData(
    { name: "child", description: "child", parameters: schema },
    childEdges.findIndex((edge) => edge.equals(childEntry)),
  ), childEdges)
  const rootEntry = source.append(encoder.encode("ROOT"), [])
  const rootEdges = edgeSet([rootEntry, child, ...tools.tools.map((tool) => toolDefinitionAddress(source, tool.definition))])
  const root = source.append(contextDescriptorData(
    { name: "root", description: "root", parameters: schema },
    rootEdges.findIndex((edge) => edge.equals(rootEntry)),
  ), rootEdges)
  const rootContexts: Context[] = []
  const model: Model = {
    generate: async (context) => {
      if (systemOf(context) === "CHILD") {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return ScriptedModel.say("child done")
      }
      rootContexts.push(context)
      if (context.messages.filter((message) => message.role === "tool").length === 0) {
        return ScriptedModel.bundle({ tool: "child", args: {} }, { tool: "spawn", args: { command: "worker", waitMs: 1 } })
      }
      return ScriptedModel.say("root done")
    },
  }
  const memory = volatileMemory()
  const transitions: string[] = []
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes,
    model: () => model,
    tools: tools.tools,
    observe: (event) => { if (event.kind === "machine.head") transitions.push(event.transition) },
  })
  await machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))

  const run = await machine.run(6)

  assert.equal(run.steps, 4)
  assert.equal(rootContexts.length, 3)
  assert.equal(rootContexts[1]?.messages.filter((message) => message.role === "tool").length, 2)
  assert.equal(transitions.filter((transition) => transition === "result").length, 2)
  await tools.shutdown()
})

test("raw call addresses a connected tool without opening a frame", async () => {
  const source = volatileMemory()
  const definition = { name: "echo", description: "return the argument", parameters: schema }
  const toolAddress = source.append(toolDefinitionData(definition), [])
  const argument = source.append(encodeJson({ value: 7 }), [])
  const entry = source.append(encoder.encode(`ECHO ${reference(toolAddress)} ${reference(argument)}`), [toolAddress, argument])
  const rootEdges = edgeSet([entry])
  const root = source.append(contextDescriptorData(
    { name: "root", description: "root", parameters: schema },
    rootEdges.findIndex((edge) => edge.equals(entry)),
  ), rootEdges)
  let invokedArgument: string | undefined
  const echo: Tool = {
    definition,
    execute: (_memory, invocation) => {
      invokedArgument = invocation.argument.toString()
      return Promise.resolve(invocation.argument)
    },
  }
  const model = new ScriptedModel([
    ScriptedModel.call("call", { tool: reference(toolAddress), argument: reference(argument) }),
    ScriptedModel.say("done"),
  ])
  const memory = volatileMemory()
  const transitions: string[] = []
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes,
    model: () => model,
    tools: [echo],
    observe: (event) => { if (event.kind === "machine.head") transitions.push(event.transition) },
  })
  await machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))

  await machine.run(3)

  assert.equal(machine.status, "terminal")
  assert.equal(invokedArgument, argument.toString())
  assert.equal(memory.get(new Block(encodeJson({ tool: reference(toolAddress), argument: reference(argument) }), [toolAddress, argument]).address), undefined)
  const replayed = model.contexts[1]?.messages.find((message) => message.role === "assistant" && message.calls !== undefined)
  const replayedCall = replayed?.role === "assistant" ? replayed.calls?.[0] : undefined
  assert.deepEqual(replayedCall === undefined ? undefined : { tool: replayedCall.tool, args: replayedCall.args }, { tool: "echo", args: { value: 7 } })
  assert.ok(transitions.includes("result"))
  assert.equal(transitions.includes("selection"), false)
  assert.equal(transitions.includes("join"), false)
})

test("classic computer execution remains an addressed world tool", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-computer-tool-"))
  try {
    const source = volatileMemory()
    const payload = source.append(encoder.encode("payload"), [])
    const tools = new ComputerTools(new HostComputer({ root: workspace, environment: {}, isolated: false }), 4_096)
    const root = descriptor(source, payload, tools.tools)
    const memory = volatileMemory()
    const model: Model = {
      generate: async (context) => {
        const result = context.messages.find((message) => message.role === "tool")
        if (result === undefined) return ScriptedModel.call("spawn", { command: "printf CODE", waitMs: 1_000 })
        assert.match(result.content.flatMap((part) => part.kind === "text" ? [part.text] : part.mediaType === "application/json" ? [new TextDecoder().decode(part.data)] : []).join(""), /"stdout":"CODE"/)
        return ScriptedModel.say("DONE")
      },
    }
    const trace: string[] = []
    const machine = new Machine({
      memory,
      heads: new VolatileHead(),
      resultBytes,
      model: () => model,
      tools: tools.tools,
      observe: (event) => trace.push(event.kind),
    })
    await machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))

    const run = await machine.run(3)

    assert.equal(run.steps, 2)
    assert.equal(machine.status, "terminal")
    assert.equal(trace.filter((kind) => kind === "processor.fork").length, 0)
    assert.equal(trace.filter((kind) => kind === "processor.join").length, 0)
    assert.equal(trace.filter((kind) => kind === "processor.result").length, 1)
    assert.equal(trace.filter((kind) => kind === "machine.model").length, 2)
    await tools.shutdown()
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("isolated commands run with hidden state beneath host /tmp, nested hidden paths in any order, and retain workspace writes", { skip: !HostComputer.isolationAvailable(), timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-isolated-state-"))
  const lifetime = new AbortController()
  try {
    const state = join(directory, "state")
    const workspace = join(state, "workspace")
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(state, "private"), "hidden fixture")
    // The machine's own record beneath the hidden directory, named first: hidden with its parent, never mounted over it.
    mkdirSync(join(state, "record"))
    writeFileSync(join(state, "record", "head"), "hidden record")
    const computer = new HostComputer({ root: workspace, temporary: join(workspace, ".tmp"), hidden: [join(state, "record"), state], environment: {}, isolated: true })
    const process = await computer.spawn({ request: "isolated", command: `test ! -e '${state}/private' && test ! -e '${state}/record' && printf READY > /workspace/result && printf TEMP > /tmp/result && cat /workspace/result` }, lifetime.signal)
    const events: ComputerEvent[] = []
    for await (const event of process.events()) events.push(event)
    assert.deepEqual(events.at(-1), { kind: "exit", code: 0, signal: null })
    assert.equal(events.flatMap(event => event.kind === "stdout" ? [decoder.decode(event.bytes)] : []).join(""), "READY")
    assert.equal(readFileSync(join(workspace, "result"), "utf8"), "READY")
    assert.equal(readFileSync(join(workspace, ".tmp/result"), "utf8"), "TEMP")
    assert.equal(readFileSync(join(state, "private"), "utf8"), "hidden fixture")
  } finally {
    lifetime.abort()
    rmSync(directory, { recursive: true, force: true })
  }
})

test("HostComputer exposes process input and ordered output", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-computer-"))
  const lifetime = new AbortController()
  try {
    const process = await new HostComputer({ root, environment: {}, isolated: false, terminationGraceMs: 100 }).spawn({ request: "request", command: "cat" }, lifetime.signal)
    await process.write(encoder.encode("hello"))
    await process.close()
    const events: ComputerEvent[] = []
    for await (const event of process.events()) events.push(event)
    const stdout = events.flatMap((event) => event.kind === "stdout" ? [event.bytes] : [])[0]
    assert.equal(decoder.decode(stdout), "hello")
    assert.deepEqual(events.at(-1), { kind: "exit", code: 0, signal: null })
  } finally {
    lifetime.abort()
    rmSync(root, { recursive: true, force: true })
  }
})

test("stopping and closing an already exited host process both settle", { timeout: 3000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-exited-process-"))
  const lifetime = new AbortController()
  try {
    const process = await new HostComputer({ root, environment: {}, isolated: false }).spawn({ request: "exited", command: "true" }, lifetime.signal)
    for await (const event of process.events()) if (event.kind === "exit") assert.equal(event.code, 0)
    await process.close()
    await process.stop()
    await process.stop()
  } finally {
    lifetime.abort()
    rmSync(root, { recursive: true, force: true })
  }
})

test("stop observes signal settlement before sampling survivors", { timeout: 5000 }, async () => {
  class DelayedExit extends LinuxPlatform {
    until = 0
    sampledEarly = false
    override signal(group: number, signal: NodeJS.Signals): void {
      if (signal === "SIGKILL") this.until = performance.now() + 150
      super.signal(group, signal)
    }
    override survivors(group: number, except: number): readonly string[] {
      return this.until > performance.now() ? ["fixture awaiting signal delivery"] : super.survivors(group, except)
    }
    override left(before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[] {
      this.sampledEarly = this.until > performance.now()
      return super.left(before, group, mark)
    }
  }
  const root = mkdtempSync(join(tmpdir(), "berry-signal-settle-"))
  const lifetime = new AbortController()
  const platform = new DelayedExit()
  try {
    const child = await new HostComputer({ root, environment: {}, isolated: false, platform, terminationGraceMs: 20 }).spawn({ request: "settle", command: "echo ready; sleep 30" }, lifetime.signal)
    const events = child.events()[Symbol.asyncIterator]()
    assert.equal((await events.next()).value?.kind, "stdout")
    await child.stop()
    assert.ok(platform.until > 0, "forced termination was observed")
    assert.equal(platform.sampledEarly, false, "signal acceptance is not evidence of process exit")
    assert.equal((await events.next()).value?.kind, "exit")
  } finally { lifetime.abort(); rmSync(root, { recursive: true, force: true }) }
})

test("an exit that arrives while the output files are still opening is not lost", { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-fast-exit-"))
  const lifetime = new AbortController()
  try {
    const computer = new HostComputer({ root, environment: {}, isolated: false })
    const processes = await Promise.all(Array.from({ length: 16 }, (_, at) => computer.spawn({ request: `fast-${at}`, command: "true" }, lifetime.signal)))
    for (const process of processes) {
      let exit: ComputerEvent | undefined
      for await (const event of process.events()) if (event.kind === "exit") exit = event
      assert.deepEqual(exit, { kind: "exit", code: 0, signal: null })
    }
  } finally {
    lifetime.abort()
    rmSync(root, { recursive: true, force: true })
  }
})

class ChunkedProcess implements ComputerProcess {
  readonly cwd = "/"
  readonly #events: ComputerEvent[] = []
  readonly #waiters = new Set<() => void>()
  #done = false

  emit(event: ComputerEvent): void {
    this.#events.push(event)
    if (event.kind === "exit") this.#done = true
    for (const waiter of this.#waiters) waiter()
    this.#waiters.clear()
  }

  write(bytes: Uint8Array): Promise<number> { return Promise.resolve(bytes.length) }
  close(): Promise<void> { return Promise.resolve() }
  stop(): Promise<void> { if (!this.#done) this.emit({ kind: "exit", code: 0, signal: null }); return Promise.resolve() }
  release(): void { this.#done = true; for (const waiter of this.#waiters) waiter(); this.#waiters.clear() }

  events(): AsyncIterable<ComputerEvent> {
    const process = this
    return (async function* () {
      for (;;) {
        while (process.#events.length > 0) {
          const event = process.#events.shift() as ComputerEvent
          yield event
          if (event.kind === "exit") return
        }
        if (process.#done) return
        await new Promise<void>((resolve) => process.#waiters.add(resolve))
      }
    })()
  }
}

const observe = async (tools: ComputerTools, memory: Memory, name: string, args: Json, extra: Readonly<{ batch?: number }> = {}): Promise<Readonly<Record<string, unknown>>> => {
  const tool = tools.tools.find((held) => held.definition.name === name)!
  const value = await tool.execute(memory, {
    request: memory.append(encoder.encode(`${name}-${Math.random()}`), []), slot: 0,
    tool: memory.append(encodeJson(tool.definition), []), argument: memory.append(encodeJson(args), []),
    ...extra,
  })
  return JSON.parse(decoder.decode(memory.get(value)!.data())) as Readonly<Record<string, unknown>>
}

test("process output is text: chunks of one stream coalesce, a split UTF-8 sequence waits for its continuation, bytes that are not UTF-8 stay hex", async () => {
  const process = new ChunkedProcess()
  const tools = new ComputerTools({ spawn: () => Promise.resolve(process) }, 1_024)
  const memory = volatileMemory()
  try {
    const snowman = encoder.encode("☃")
    process.emit({ kind: "stdout", bytes: encoder.encode("one ") })
    process.emit({ kind: "stdout", bytes: snowman.slice(0, 1) })
    const started = await observe(tools, memory, "spawn", { command: "worker", waitMs: 50 })
    assert.equal(started["state"], "running")
    assert.deepEqual(started["events"], [{ stdout: "one " }], "the incomplete sequence is held back, not shown as hex")
    assert.equal(started["note"], STILL_RUNNING)
    const id = started["process"] as string
    process.emit({ kind: "stdout", bytes: snowman.slice(1) })
    process.emit({ kind: "stdout", bytes: encoder.encode(" two") })
    process.emit({ kind: "stderr", bytes: encoder.encode("warn") })
    process.emit({ kind: "stdout", bytes: new Uint8Array([0xff, 0xfe]) })
    const more = await observe(tools, memory, "stdin", { process: id, waitMs: 50 })
    assert.deepEqual(more["events"], [{ stdout: "☃ two" }, { stderr: "warn" }, { stdout: { hex: "fffe" } }])
    assert.equal(more["written"], 0, "stdin with neither text nor from only observes")
    assert.equal(more["state"], "running")
    assert.equal(more["note"], undefined, "the road to the rest is spelled once, on the spawn receipt, not beside every later read")
    process.emit({ kind: "exit", code: 3, signal: null })
    const ended = await observe(tools, memory, "stdin", { process: id, waitMs: 5_000 })
    assert.equal(ended["state"], "exited")
    assert.deepEqual(ended["events"], [{ exit: { code: 3, signal: null } }])
    assert.equal(ended["note"], undefined)
  } finally {
    await tools.shutdown()
  }
})

test("typed stdin text is a line unless end closes the stream; the receipt states the appended newline", async () => {
  const process = new Process()
  const tools = new ComputerTools({ spawn: () => Promise.resolve(process) }, 1_024)
  const memory = volatileMemory()
  try {
    const started = await observe(tools, memory, "spawn", { command: "worker", waitMs: 10 })
    const id = started["process"] as string
    const typed = await observe(tools, memory, "stdin", { process: id, text: "wc -l file", waitMs: 10 })
    assert.equal(typed["written"], 11)
    assert.equal(typed["newlineAppended"], true)
    const complete = await observe(tools, memory, "stdin", { process: id, text: "echo done\n", waitMs: 10 })
    assert.equal(complete["written"], 10)
    assert.equal(complete["newlineAppended"], undefined)
    const document = await observe(tools, memory, "stdin", { process: id, text: "exact bytes", end: true, waitMs: 10 })
    assert.equal(document["written"], 11)
    assert.equal(document["newlineAppended"], undefined)
    assert.deepEqual(process.writes.map((bytes) => decoder.decode(bytes)), ["wc -l file\n", "echo done\n", "exact bytes"])
  } finally {
    await tools.shutdown()
  }
})

test("an observation returns when output settles, long before its bound", async () => {
  const process = new ChunkedProcess()
  const tools = new ComputerTools({ spawn: () => Promise.resolve(process) }, 1_024)
  const memory = volatileMemory()
  try {
    setTimeout(() => process.emit({ kind: "stdout", bytes: encoder.encode("prompt> ") }), 20)
    const before = performance.now()
    const started = await observe(tools, memory, "spawn", { command: "repl", waitMs: 30_000 })
    const elapsed = performance.now() - before
    assert.deepEqual(started["events"], [{ stdout: "prompt> " }])
    assert.ok(elapsed < 5_000, `settled in ${elapsed} ms rather than waiting out the bound`)
  } finally {
    await tools.shutdown()
  }
})

const hostTools = (workspace: string): ComputerTools => new ComputerTools(new HostComputer({ root: workspace, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 }), 1_048_576)

test("machine-owned sessions stop at shutdown while shared computer sessions may persist", async () => {
  class OwnedProcess extends ChunkedProcess {
    stopped = 0
    released = 0
    override stop(): Promise<void> { this.stopped++; return super.stop() }
    override release(): void { this.released++; super.release() }
  }
  for (const persistent of [false, true]) {
    const process = new OwnedProcess()
    const tools = new ComputerTools({ spawn: async () => process }, 1024, undefined, persistent)
    await observe(tools, volatileMemory(), "spawn", { command: "worker", waitMs: 1 })
    await tools.shutdown()
    assert.equal(process.stopped, persistent ? 0 : 1)
    assert.equal(process.released, persistent ? 1 : 0)
  }
})

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test("the process is the computer's: a spawned process outlives a cancelled run and the machine's shutdown while writing to its stdout; the foreground line shutdown interrupts is stopped", { timeout: 15_000 }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-process-law-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  let spawned: number | undefined
  try {
    const spawn = tools.tools.find((held) => held.definition.name === "spawn")!
    const run = new AbortController()
    const value = await spawn.execute(memory, {
      request: memory.append(encoder.encode("spawn-law"), []), slot: 0,
      tool: memory.append(encodeJson(spawn.definition), []), argument: memory.append(encodeJson({ command: "echo $$; exec sh -c 'while :; do echo tick; sleep 0.05; done'", waitMs: 300 }), []),
    }, run.signal)
    const receipt = JSON.parse(decoder.decode(memory.get(value)!.data())) as { state: string; events: { stdout?: string }[] }
    assert.equal(receipt.state, "running")
    spawned = Number(receipt.events[0]?.stdout?.split("\n")[0])
    assert.ok(Number.isInteger(spawned) && alive(spawned), "the receipt opens with the process id and the process lives")
    run.abort(new DOMException("interrupted", "AbortError"))
    await pause(150)
    assert.ok(alive(spawned), "a cancelled run cancels the observation, never the process")
    const line = observe(tools, memory, "exec", { command: `echo $$ > ${workspace}/line.pid; exec sleep 30`, timeoutMs: 20_000 })
    await pause(300)
    const foreground = Number(readFileSync(join(workspace, "line.pid"), "utf8").trim())
    assert.ok(alive(foreground))
    await tools.shutdown()
    const stopped = await line
    assert.equal(stopped["signal"], "SIGTERM", "the foreground line in flight at shutdown is stopped")
    assert.equal(stopped["outcome"], undefined)
    assert.ok(!alive(foreground))
    await pause(200)
    assert.ok(alive(spawned), "the spawned process stays after shutdown, its stdout still a file on the computer")
  } finally {
    if (spawned !== undefined) { try { process.kill(spawned, "SIGKILL") } catch { /* already gone */ } }
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a background child does not hold a exec line: the line returns when the shell exits", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-exec-background-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const before = performance.now()
    const receipt = await observe(tools, memory, "exec", { command: "sleep 2 & echo started" })
    assert.ok(performance.now() - before < 1_500, "the line returned before its background child ended")
    assert.equal(receipt["exitCode"], 0)
    assert.equal(receipt["stdout"], "started\n")
    assert.equal(receipt["outcome"], undefined)
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("exec runs one line to termination and its receipt is data: exit code, streams as text, ms", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-exec-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const receipt = await observe(tools, memory, "exec", { command: "printf CODE; echo diagnostic >&2; exit 3" })
    assert.equal(receipt["ok"], undefined, "exitCode and signal describe execution; there is no second success flag")
    assert.equal(receipt["exitCode"], 3)
    assert.equal(receipt["signal"], null)
    assert.equal(receipt["stdout"], "CODE")
    assert.equal(receipt["stderr"], "diagnostic\n")
    assert.equal(typeof receipt["ms"], "number")
    assert.equal(receipt["outcome"], undefined)
    assert.equal(receipt["note"], undefined)
    const missing = await observe(tools, memory, "exec", { command: "no_such_program_xyz -ef 2>/dev/null | head -3" })
    assert.equal(missing["exitCode"], 127)
    assert.equal(missing["exitCode"], 127)
    assert.equal(missing["note"], undefined, "an exit code alone does not prove its cause")
    const relative = await observe(tools, memory, "exec", { command: "./no_such_dir/tool 2>/dev/null" })
    assert.equal(relative["exitCode"], 127)
    assert.equal(relative["cwd"], workspace, "the observed directory remains explicit")
    // A stream that is mostly text with a few bytes no UTF-8 decodes is text, its words in view and the bytes replaced.
    const mixed = await observe(tools, memory, "exec", { command: "printf 'bad CRC \\xff\\xfe (should be b0725dc4)\\n'" })
    assert.match(String(mixed["stdout"]), /^bad CRC \uFFFD\uFFFD \(should be b0725dc4\)\n$/, "a mostly-text stream shows its words, never a hex dump")
    const piped = await observe(tools, memory, "exec", { command: "cat | tr a-z A-Z", input: "typed input" })
    assert.equal(piped["stdout"], "TYPED INPUT", "input is written whole before EOF")
    const closed = await observe(tools, memory, "exec", { command: "cat; echo done" })
    assert.equal(closed["stdout"], "done\n", "without input, stdin starts closed and cat returns at once")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a process that ends unasked is delivered once by the ledger: the observation names it with its exit, its line and its journal, then it stands as ended", { timeout: 15000 }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-ledger-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const started = await observe(tools, memory, "spawn", { command: "sleep 0.3; echo bye; exit 2", waitMs: 50 })
    assert.equal(started["state"], "running")
    assert.equal(tools.running, 1)
    const living = await tools.ledger() as readonly Readonly<Record<string, unknown>>[]
    assert.equal(living.length, 1)
    assert.equal(living[0]!["state"], "running")
    assert.equal(living[0]!["command"], "sleep 0.3; echo bye; exit 2", "the ledger names the line the process runs")
    assert.ok(typeof living[0]!["liveness"] === "object" && living[0]!["liveness"] !== null, "a live entry carries its liveness since the last look")
    await new Promise((resolve) => setTimeout(resolve, 900))
    assert.equal(tools.running, 0, "activity counting must leave the pending exit observation intact")
    const ended = await tools.ledger() as readonly Readonly<Record<string, unknown>>[]
    assert.equal(ended.length, 1, "the end is delivered by the observation that follows it, unasked")
    assert.equal(ended[0]!["state"], "exited")
    assert.equal(ended[0]!["code"], 2)
    assert.equal(ended[0]!["process"], started["process"])
    assert.equal(ended[0]!["outputBytes"], 4)
    assert.equal(ended[0]!["journal"], started["journal"], "the ledger names the journal the receipt named")
    assert.deepEqual(await tools.ledger(), [], "an end is delivered once: a delivered end leaves the ledger")
    await assert.rejects(observe(tools, memory, "stdin", { process: String(started["process"]), waitMs: 10 }), /it exited and its exit was delivered/, "a delivered end takes no stdin")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("the wall releases the line: past timeoutMs the wait ends and the line goes on as a process the receipt names; stdin reads on to its exit", { timeout: 15000 }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-exec-wall-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const before = performance.now()
    const receipt = await observe(tools, memory, "exec", { command: "echo early; sleep 1; echo late", timeoutMs: 300 })
    assert.ok(performance.now() - before < 10_000)
    assert.equal(receipt["outcome"], "released")
    assert.equal(receipt["stdout"], "early\n")
    assert.equal(receipt["exitCode"], null)
    assert.deepEqual(receipt["delivered"], { stdout: 6, stderr: 0 })
    assert.match(String(receipt["note"]), /wall stood at 300 ms.*the wait ended, the line did not; it continues on the computer as process .*stop ends it.*runs under spawn/)
    // Liveness rides the receipt of a line that goes on: the kernel's numbers on the group, the youngest process named.
    assert.match(String(receipt["liveness"]), /^(no CPU time|\d+ ms of CPU time) in the \d+ ms since the launch, (nothing written to files|[\d.]+ (B|kB) written to files[^;]*); the youngest process, sleep, is sleeping/)
    // The window speaks short for processes: the request's first twelve characters and the slot name the line.
    const short = `${String(receipt["process"]).slice(0, 12)}:${String(receipt["process"]).split(":")[1]}`
    const glimpse = await observe(tools, memory, "stdin", { process: short, waitMs: 50, until: "output" })
    assert.equal(glimpse["process"], receipt["process"], "a short identity resolves to the line it names")
    const glance = await observe(tools, memory, "stdin", { process: String(receipt["process"]), waitMs: 100, until: "output" })
    assert.equal(glance["state"], "running")
    assert.match(String(glance["liveness"]), /in the [\d.]+ (ms|s) since the last look, [^;]*; the youngest process, sleep, is sleeping/, "a later look counts from the previous one")
    const rest = await observe(tools, memory, "stdin", { process: String(receipt["process"]), waitMs: 5_000, until: "exit" })
    assert.equal(rest["state"], "exited", "the released line is read on to its exit")
    assert.equal(rest["liveness"], undefined, "an exited process has no liveness")
    assert.ok(JSON.stringify(rest["events"]).includes("late"), "nothing the line said after the wall is lost")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("shell receipts retain real exit semantics without wrapper-authored stderr", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-shell-status-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    for (const [command, code, stdout] of [
      ["false && printf unreachable", 1, ""],
      ["false; printf survived", 0, "survived"],
      ["f() { return 7; }; f", 7, ""],
      ["(exit 9)", 9, ""],
      ["false | cat", 1, ""],
      ["exit 124", 124, ""],
      ["exit 126", 126, ""],
      ["exit 127", 127, ""],
      ["exit 139", 139, ""],
    ] as const) {
      const receipt = await observe(tools, memory, "exec", { command })
      assert.equal(receipt["exitCode"], code, command)
      assert.equal(receipt["stdout"], stdout, command)
      assert.equal(receipt["stderr"], "", "the shell's own stderr is not overwritten by diagnostic prose")
    }
  } finally { await tools.shutdown(); rmSync(workspace, { recursive: true, force: true }) }
})

test("pipefail preserves the actual status without inferring which shell stages ran", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-exec-141-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const receipt = await observe(tools, memory, "exec", { command: `yes | head -1 && touch ${workspace}/after` })
    assert.equal(receipt["exitCode"], 141)
    assert.equal(receipt["note"], undefined)
    const handled = await observe(tools, memory, "exec", { command: "false || printf recovered; exit 141" })
    assert.equal(handled["stdout"], "recovered")
    assert.equal(handled["signal"], null)
    assert.equal(handled["note"], undefined, "an explicit exit 141 is not evidence of SIGPIPE")
    assert.ok(!existsSync(join(workspace, "after")), "the stage after the pipeline did not run")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a refusal of an unknown argument names the tool refusing and the tool the argument belongs to", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-exec-owner-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    await assert.rejects(observe(tools, memory, "exec", { command: "true", until: "exit", waitMs: 10 }), /exec refused: unknown argument: until \(until is an argument of spawn and stdin\); unknown argument: waitMs \(waitMs is an argument of spawn and stdin\)\. Required fields: \["command"\]/)
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a long stream rests as its own Block the receipt names with size and head", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-exec-stream-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const receipt = await observe(tools, memory, "exec", { command: `head -c ${INLINE_BYTES + 10_000} /dev/zero | tr '\\0' a` })
    const stdout = receipt["stdout"] as Record<string, unknown>
    assert.equal(stdout["bytes"], INLINE_BYTES + 10_000)
    assert.match(String(stdout["address"]), /^sha256:[0-9a-f]{64}$/)
    assert.equal(String(stdout["head"]).length, INLINE_BYTES / 2, "the part shown is the bound's worth: one bound for a stream within it and past it, halved when both streams overflow")
    const block = memory.get(Address.parse(String(stdout["address"]).slice(7)))
    assert.equal(block?.data().length, INLINE_BYTES + 10_000)
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a process identity without its slot resolves when unique; a wrong one is refused with the live list; a delivered exit ends the attachment", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-identity-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const started = await observe(tools, memory, "spawn", { command: "cat", waitMs: 50 })
    const id = started["process"] as string
    assert.match(id, /^[0-9a-f]{64}:0$/)
    const echoed = await observe(tools, memory, "stdin", { process: id.slice(0, 64), text: "ping", waitMs: 2_000 })
    assert.deepEqual(echoed["events"], [{ stdout: "ping\n" }])
    await assert.rejects(observe(tools, memory, "stdin", { process: "0".repeat(64), text: "x" }), new RegExp(`process does not stand: 0{64}\\. A child invocation listed in the observation is not a process: it delivers its result on its own and is not stopped\\. Attached: ${id}\\. A process identity is the process field of a spawn receipt`))
    const ended = await observe(tools, memory, "stdin", { process: id, text: "", end: true, waitMs: 2_000 })
    assert.equal(ended["state"], "exited")
    await assert.rejects(observe(tools, memory, "stop", { process: id }), /it exited and its exit was delivered.*No process is attached to this machine.*a finished command needs no stop/)
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("diagnostics carry a receipt's numeric face and the process lifecycle, never its words, and name a call by its tool and its subject as the one view does", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-computer-face-"))
  try {
    const source = volatileMemory()
    const payload = source.append(encoder.encode("payload"), [])
    const memory = volatileMemory()
    const events: unknown[] = []
    const observe = (event: unknown): void => { events.push(event) }
    const tools = new ComputerTools(new HostComputer({ root: workspace, environment: {}, isolated: false }), 4_096, observe)
    const root = descriptor(source, payload, tools.tools)
    const model: Model = {
      generate: async (context) => context.messages.some((message) => message.role === "tool")
        ? ScriptedModel.say("DONE")
        : ScriptedModel.call("exec", { command: "printf 'SECRET%s' WORD; exit 3", timeoutMs: 5_000 }),
    }
    const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes, model: () => model, tools: tools.tools, observe })
    await machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))
    await machine.run(3)
    const kinds = events.map((event) => (event as { kind: string }).kind)
    const begin = events.find((event) => (event as { kind: string }).kind === "machine.tool.begin") as { name: string; subject: string; sessid: string; argumentBytes: number; facts: Record<string, unknown> }
    const end = events.find((event) => (event as { kind: string }).kind === "machine.tool.end") as { name: string; subject: string; value: string; valueBytes: number; facts: Record<string, unknown> }
    // A call is named as the sessions view names it, so a log says what was run without the record beside it
    // (2026-09-20: a failed task's log held its generations and not one of its calls).
    assert.deepEqual([begin.name, begin.subject, end.name, end.subject], ["exec", "printf 'SECRET%s' WORD; exit 3", "exec", "printf 'SECRET%s' WORD; exit 3"])
    assert.match(begin.sessid, /^[0-9a-f]{64}$/)
    assert.equal(begin.facts["timeoutMs"], 5_000)
    assert.ok(begin.argumentBytes > 0)
    assert.equal(end.facts["exitCode"], 3)
    assert.equal(end.facts["ok"], undefined)
    assert.equal(typeof end.facts["ms"], "number")
    assert.match(end.value, /^[0-9a-f]{64}$/)
    assert.ok(end.valueBytes > 0)
    assert.deepEqual(kinds.filter((kind) => kind.startsWith("computer.")), ["computer.launch", "computer.exit"])
    const exit = events.find((event) => (event as { kind: string }).kind === "computer.exit") as { code: number | null; outputBytes: number }
    assert.equal(exit.code, 3)
    assert.equal(exit.outputBytes, "SECRETWORD".length)
    const generation = events.find((event) => (event as { kind: string }).kind === "machine.model") as { frameSteps: number }
    assert.equal(generation.frameSteps, 1)
    assert.ok(!JSON.stringify(events).includes("SECRETWORD"), "the words of the receipt stay in the record")
    await tools.shutdown()
    assert.deepEqual((events.at(-1) as { kind: string; attachments: number }).kind, "computer.shutdown")
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a wait never outlives the run: the foreground wall stands at the run's remaining wall clock", { timeout: 10000 }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-run-wall-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const tool = tools.tools.find((held) => held.definition.name === "exec")!
    const started = performance.now()
    const value = await tool.execute(memory, { request: memory.append(encoder.encode("wall"), []), slot: 0, tool: memory.append(encodeJson(tool.definition), []), argument: memory.append(encodeJson({ command: "sleep 5", timeoutMs: 60_000 }), []), remainingMs: 300 })
    const receipt = JSON.parse(decoder.decode(memory.get(value)!.data())) as Record<string, unknown>
    assert.equal(receipt["outcome"], "released")
    assert.match(String(receipt["note"]), /the foreground wall stood at 300 ms \(the run's remaining wall clock less the return's reserve, less than the [0-9]+ ms asked\)|the foreground wall stood at 300 ms \(the run's remaining wall clock, less than the 60000 ms asked\)/)
    assert.ok(performance.now() - started < 3000, "the wait ended with the run's remainder, not the asked wall")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("the receipt names the shell's facts: the directory the line started in, the survivors it left, and the batch it ran in", { timeout: 15000 }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-shell-facts-"))
  mkdirSync(join(workspace, "sub"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const plain = await observe(tools, memory, "exec", { command: "pwd" })
    assert.equal(plain["cwd"], realpathSync(workspace))
    assert.equal(plain["left"], undefined)
    assert.equal(plain["concurrent"], undefined)
    const below = await observe(tools, memory, "exec", { command: "pwd", cwd: "sub" })
    assert.equal(below["cwd"], realpathSync(join(workspace, "sub")))
    const orphaned = await observe(tools, memory, "exec", { command: "sleep 2 & echo started" })
    assert.equal(orphaned["exitCode"], 0)
    assert.equal(orphaned["stdout"], "started\n")
    const left = orphaned["left"]
    assert.ok(Array.isArray(left) && left.length === 1 && /^\d+ sleep$/.test(String(left[0])), `the survivor is named: ${JSON.stringify(left)}`)
    assert.match(String(orphaned["note"]), /left alive after the shell exited: \d+ sleep; they stay on the computer untracked, their output going where the line sent it\. Any process expected to outlive one foreground wall.*runs under spawn/)
    // A daemon that made its own session is the line's work all the same: born during the line, alive after it, named.
    const detached = await observe(tools, memory, "exec", { command: 'setsid sleep 30 >/dev/null 2>&1 </dev/null & child=$!; for attempt in {1..200}; do [ "$(cat /proc/$child/comm 2>/dev/null)" = sleep ] && { echo detached; exit 0; }; sleep 0.01; done; kill "$child"; exit 1' })
    const stray = detached["left"]
    assert.ok(Array.isArray(stray) && stray.length >= 1 && stray.every((name) => /^\d+ (sleep|setsid)$/.test(String(name))), `the stray in its own session is named: ${JSON.stringify(stray)}`)
    for (const name of stray) try { process.kill(Number(String(name).split(" ")[0]), "SIGKILL") } catch { /* already gone */ }
    const walled = await observe(tools, memory, "exec", { command: "echo early; sleep 30", timeoutMs: 300 })
    assert.equal(walled["outcome"], "released")
    assert.match(String(walled["note"]), /the foreground wall stood at 300 ms: the wait ended, the line did not; it continues on the computer as process [0-9a-f]{64}:0.*stdout and stderr so far hold 6 and 0 bytes/)
    await observe(tools, memory, "stop", { process: String(walled["process"]) })
    const silent = await observe(tools, memory, "exec", { command: "sleep 30", timeoutMs: 300 })
    assert.match(String(silent["note"]), /stdout and stderr so far hold 0 and 0 bytes/)
    await observe(tools, memory, "stop", { process: String(silent["process"]) })
    const batched = await observe(tools, memory, "exec", { command: "true" }, { batch: 3 })
    assert.equal(batched["concurrent"], 3, "a call launched alongside siblings names the batch")
  } finally {
    await tools.shutdown()
    await pause(2500)
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("the stop ends the group: a released line's child that ignores SIGTERM does not outlive the stop, and the receipt names only true escapees", { timeout: 20000 }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-wall-group-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const stubborn = await observe(tools, memory, "exec", { command: "sh -c 'trap \"\" TERM; echo $$ > pid; sleep 30' & sleep 30", timeoutMs: 300 })
    assert.equal(stubborn["outcome"], "released")
    const pid = Number(readFileSync(join(workspace, "pid"), "utf8").trim())
    assert.equal(alive(pid), true, "the wall lets the line live")
    const stopped = await observe(tools, memory, "stop", { process: String(stubborn["process"]) })
    await pause(300)
    assert.equal(alive(pid), false, "past the grace of a stop the group is killed whatever the shell did")
    assert.equal(stopped["state"], "exited")
    assert.equal(JSON.stringify(stopped["events"]).includes("left"), false, "a killed process is not a survivor")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("stdin to a process that has exited writes nothing and delivers the exit; the receipt fits its window: two streams share one inline bound", { timeout: 15000 }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-stdin-exited-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const started = await observe(tools, memory, "spawn", { command: "sleep 0.2; echo hello", waitMs: 50 })
    const process = String(started["process"])
    assert.equal(started["state"], "running")
    await pause(600)
    const late = await observe(tools, memory, "stdin", { process, text: "anything", waitMs: 200 })
    assert.equal(late["written"], 0)
    assert.equal(late["state"], "exited")
    assert.match(String(late["note"]), /the process had exited before this input; nothing was written, and its exit is delivered here/)
    const each = Math.floor(INLINE_BYTES * 3 / 4)
    const wide = await observe(tools, memory, "exec", { command: `head -c ${each} /dev/zero | tr '\\0' a; head -c ${each} /dev/zero | tr '\\0' b >&2` })
    const out = wide["stdout"]; const err = wide["stderr"]
    assert.ok(typeof out === "object" || typeof err === "object", "past the shared bound the larger stream rests as a Block")
    assert.ok(JSON.stringify(wide).length < 1024 * 1024, "the receipt fits the default result window (BERRY_RESULT_BYTES)")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("the process journal: output rests under a known directory with pid and exit, is kept after the end, is attached again by a later computer, and stops a process past its bound", { timeout: 20000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-journal-"))
  const journal = join(root, "journal")
  const first = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200, journal, journalBytes: 4_000 })
  try {
    const memory = volatileMemory()
    const tools = new ComputerTools(first, 1_000_000)
    const started = await observe(tools, memory, "spawn", { command: "echo hello; sleep 3; echo bye", waitMs: 300 })
    const id = String(started["process"])
    assert.equal(started["journal"], join(journal, id), "the receipt names the journal directory")
    assert.deepEqual(started["delivered"], { stdout: 6, stderr: 0 }, "the receipt carries the cursor")
    assert.equal(readFileSync(join(journal, id, "out"), "utf8"), "hello\n", "the journal holds what the process said")
    const pid = Number(readFileSync(join(journal, id, "pid"), "utf8").trim())
    assert.ok(alive(pid), "the pid file names the live process")
    assert.deepEqual(JSON.parse(readFileSync(join(journal, id, "launch"), "utf8")), { command: "echo hello; sleep 3; echo bye", cwd: ".", environment: [] }, "the recorded launch: the journal spells what was launched")
    tools.shutdown()
    await pause(100)
    assert.ok(alive(pid), "release lets the process be")
    const later = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200, journal, journalBytes: 4_000 })
    assert.deepEqual(later.attached(), [id], "a later computer sees the standing process by its journal")
    const again = new ComputerTools(later, 1_000_000)
    await again.revived
    const rest = await observe(again, memory, "stdin", { process: id, waitMs: 8_000, until: "exit" })
    assert.equal(rest["state"], "exited", "the attachment reads on to the exit")
    const out = JSON.stringify(rest["events"])
    assert.ok(out.includes("hello") && out.includes("bye"), `the journal is read from its first byte: ${out}`)
    assert.equal(existsSync(join(journal, id, "out")), true, "the journal stays after the end")
    assert.equal(later.attached().length, 0, "an ended process is no attachment")
    const orphan = await observe(again, memory, "spawn", { command: "echo alone; sleep 0.5", waitMs: 100 })
    const orphanId = String(orphan["process"])
    await again.shutdown()
    await pause(1500)
    // The machine that launched it is gone before the exit: nothing wrote the exit file (here, it is removed).
    rmSync(join(journal, orphanId, "exit"), { force: true })
    const third = new ComputerTools(new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200, journal, journalBytes: 4_000 }), 1_000_000)
    await third.revived
    const gone = await observe(third, memory, "stdin", { process: orphanId, waitMs: 2_000, until: "exit" })
    assert.equal(gone["state"], "exited", "a process that ended while no machine held it is read through its journal on demand")
    const exitOfGone = (gone["events"] as { exit?: { code: number | null; unknown?: boolean; note?: string } }[]).find((event) => event.exit !== undefined)?.exit
    assert.ok(exitOfGone !== undefined && exitOfGone.unknown === true && exitOfGone.code === null && /no machine held it/.test(String(exitOfGone.note)), `the exit no machine saw says so: ${JSON.stringify(gone["events"])}`)
    assert.ok(JSON.stringify(gone["events"]).includes("alone"), "its output is the journal's")
    await third.shutdown()
    const again2 = new ComputerTools(later, 1_000_000)
    const loud = await observe(again2, memory, "spawn", { command: "yes | head -c 20000; sleep 5", waitMs: 3_000, until: "exit" })
    const exit = (loud["events"] as { exit?: { overflow?: number } }[]).find((event) => event.exit !== undefined)?.exit
    assert.ok(exit !== undefined && typeof exit.overflow === "number" && exit.overflow > 4_000, `a process past the journal's bound is stopped and the exit says at which byte: ${JSON.stringify(loud["events"])}`)
    await again2.shutdown()
  } finally {
    await first.attached().length
    rmSync(root, { recursive: true, force: true })
  }
})

test("the receipt names the journal: every exec line's whole output rests on the computer where cp reads it", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-exec-journal-"))
  const journal = join(root, "journal")
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200, journal, journalBytes: 100_000 })
  const tools = new ComputerTools(computer, 1_000_000)
  const memory = volatileMemory()
  try {
    const receipt = await observe(tools, memory, "exec", { command: "printf 'de ad be ef'; echo oops >&2" })
    assert.equal(receipt["stdout"], "de ad be ef")
    const directory = String(receipt["journal"])
    assert.ok(directory.startsWith(journal), "the receipt names the journal directory")
    assert.equal(readFileSync(join(directory, "out"), "utf8"), "de ad be ef", "the out file holds the line's stdout")
    assert.equal(readFileSync(join(directory, "err"), "utf8"), "oops\n", "the err file holds its stderr")
  } finally {
    await tools.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test("silence is observed without guessing its cause, and actual process signals retain their names", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-muted-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const spoken = await observe(tools, memory, "exec", { command: "echo early; sleep 3 | tail -1", timeoutMs: 200 })
    assert.equal(spoken["outcome"], "released")
    assert.doesNotMatch(String(spoken["note"]), /nothing reached the journal/, "a wall that heard words is not silent")
    await observe(tools, memory, "stop", { process: String(spoken["process"]) })
    const walled = await observe(tools, memory, "exec", { command: "sleep 3 | tail -1", timeoutMs: 200 })
    assert.equal(walled["outcome"], "released")
    assert.match(String(walled["note"]), /nothing reached the journal before the wall; silence alone does not distinguish buffering, waiting and computation/)
    await observe(tools, memory, "stop", { process: String(walled["process"]) })
    const crashed = await observe(tools, memory, "exec", { command: "kill -SEGV $$" })
    assert.equal(crashed["signal"], "SIGSEGV")
    assert.equal(crashed["note"], "signal SIGSEGV ended the line (segmentation fault signal)")
    assert.doesNotMatch(String(crashed["note"]), /kills by pattern/)
    // The shell holds no word of the line: a pattern that names only the line's own words finds nothing, and a
    // pattern that names a program the line runs finds that program and never the shell.
    const self = await observe(tools, memory, "exec", { command: "pkill -9 -f berry-self-pattern-7f3a; echo survived" })
    assert.equal(self["exitCode"], 0)
    assert.equal(self["stdout"], "survived\n", "the line's own words are not in its shell's command line")
    // The program's argument is this test's alone: `sleep 30` as a pattern also named every `sleep 300` and
    // `sleep 3000` on the developer's computer, which the test killed and then counted as its own failure.
    const child = await observe(tools, memory, "exec", { command: "sleep 30.073117 & pkill -9 -f 'sleep 30[.]073117'; wait; echo done; pgrep -fc 'sleep 30[.]073117' || true" })
    assert.equal(child["exitCode"], 0)
    assert.match(String(child["stdout"]), /^done\n0\n$/, "the pattern found the program and not the shell, and pgrep counts no shell")
    const killed = await observe(tools, memory, "exec", { command: "pkill -9 -f berry-nothing-here; kill -9 $$" })
    assert.equal(killed["signal"], "SIGKILL")
    assert.equal(killed["note"], "signal SIGKILL ended the line (kill signal)")
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("an event past the inline bound rests as a Block the receipt names, so a long burst never hides the exit", async () => {
  const process = new ChunkedProcess()
  const tools = new ComputerTools({ spawn: () => Promise.resolve(process) }, 1_000_000)
  const memory = volatileMemory()
  try {
    process.emit({ kind: "stdout", bytes: encoder.encode("x".repeat(INLINE_BYTES + 1000)) })
    process.emit({ kind: "exit", code: 0, signal: null })
    const started = await observe(tools, memory, "spawn", { command: "burst", waitMs: 50 })
    const events = started["events"] as Readonly<Record<string, unknown>>[]
    const burst = events[0]!["stdout"] as Readonly<Record<string, unknown>>
    assert.match(String(burst["address"]), /^sha256:[0-9a-f]{64}$/, "the burst rests as a Block")
    assert.equal(burst["bytes"], INLINE_BYTES + 1000)
    assert.deepEqual(events[1], { exit: { code: 0, signal: null } }, "the exit stands beside it, whole")
  } finally {
    await tools.shutdown()
  }
})

test("a released line is read to its end by default: stdin without until or waitMs returns its exit", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-released-"))
  const tools = hostTools(workspace)
  const memory = volatileMemory()
  try {
    const released = await observe(tools, memory, "exec", { command: "sleep 0.5; echo done", timeoutMs: 100 })
    assert.equal(released["outcome"], "released")
    const read = await observe(tools, memory, "stdin", { process: String(released["process"]) })
    assert.equal(read["state"], "exited", "one call reads the released line to its exit")
    assert.ok(JSON.stringify(read["events"]).includes("done"))
  } finally {
    await tools.shutdown()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("the stop's receipt names the files the process wrote since its launch, as a line's receipt does", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-stop-files-"))
  const memory = volatileMemory()
  const workspace = new Workspace(new FileSystem({ root }), { bytes: 8 * 1024 * 1024, fileBytes: 1024 * 1024, entries: 1_000 })
  workspace.retain(memory)
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
  const tools = new ComputerTools(computer, 1_048_576, undefined, true, workspace)
  try {
    const spawned = await observe(tools, memory, "spawn", { command: "printf partial > out.bin; sleep 30", waitMs: 300 })
    const stopped = await observe(tools, memory, "stop", { process: String(spawned["process"]) })
    const files = stopped["files"] as Record<string, unknown>
    assert.deepEqual(files["created"], [{ path: "out.bin", bytes: 7 }], "the file the process wrote is named with its size")
    assert.match(String(stopped["note"]), /^the process created 1 file \(out\.bin 7 B\)\.$/)
  } finally {
    await tools.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test("the machine's own module processes are no commands a restart waits for; a process work spawned is", async () => {
  // Stan staging trace 2026-09-23: the browser automation a finished task had opened held the update barrier nine minutes.
  const module = new ChunkedProcess(), spawned = new ChunkedProcess()
  let next = module
  const tools = new ComputerTools({ spawn: async () => next }, 1024, undefined, false)
  await tools.launch("mcp:browser", "playwright-client")
  assert.equal(tools.running, 1, "the ledger holds the module")
  assert.equal(tools.commands, 0, "a restart does not wait for it")
  next = spawned
  await observe(tools, volatileMemory(), "spawn", { command: "server", waitMs: 1 })
  assert.equal(tools.commands, 1, "work in flight is waited for")
  await tools.end("mcp:browser")
  assert.equal(tools.running, 1)
  await tools.shutdown()
})
