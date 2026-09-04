import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { HostComputer } from "../adapters/host-computer.ts"
import { ModelExecutor } from "../adapters/model-executor.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import type { SourceSet } from "../compiler/source-format.ts"
import { Machine } from "../machine.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionData } from "../processor/context-descriptor.ts"
import { executorData } from "../processor/executor.ts"
import { encodeJson } from "../processor/json.ts"
import type { Context, Model } from "../processor/model.ts"
import { decodeArgument, type Tool } from "../processor/invocation.ts"
import type { Computer, ComputerEvent, ComputerProcess } from "../world/computer.ts"
import { BashExecutor } from "../world/bash-executor.ts"
import { ComputerTools } from "../world/computer-tools.ts"

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })

class Process implements ComputerProcess {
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

  #push(event: ComputerEvent): void {
    this.#events.push(event)
    for (const waiter of this.#waiters) waiter()
    this.#waiters.clear()
  }
}

const descriptor = (memory: Memory, payload: ReturnType<Memory["append"]>) => {
  const executor = memory.append(executorData("model"), [])
  const entry = memory.append(encoder.encode(`ROOT ${payload}`), [payload])
  const edges = edgeSet([executor, entry])
  return memory.append(contextDescriptorData(
    { name: "root", description: "root", parameters: schema },
    edges.findIndex((edge) => edge.equals(executor)),
    edges.findIndex((edge) => edge.equals(entry)),
  ), edges)
}

const toolValue = (context: Context): Readonly<Record<string, unknown>> => {
  const message = context.messages.filter((held) => held.role === "tool").at(-1)
  const text = message?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""
  return JSON.parse(text.split("\n", 1)[0] as string) as Readonly<Record<string, unknown>>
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
  const root = descriptor(source, payload)
  const names: string[] = []
  const model: Model = {
    generate: async (context) => {
      const results = context.messages.filter((message) => message.role === "tool").length
      if (results === 0) return { items: [{ kind: "call", tool: "spawn", arguments: { command: "worker", waitMs: 100 } }], finishReason: "tool" }
      const process = toolValue(context)["process"]
      if (typeof process !== "string") throw new Error("tool result omits process identity")
      if (results === 1) return { items: [{ kind: "call", tool: "stdin", arguments: { process, from: payload.toString(), waitMs: 100 } }], finishReason: "tool" }
      if (results === 2) return { items: [{ kind: "call", tool: "stop", arguments: { process } }], finishReason: "tool" }
      return { items: [{ kind: "text", text: "done" }], finishReason: "stop" }
    },
  }
  const memory = volatileMemory()
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    executors: [new ModelExecutor(() => model)],
    tools: tools.tools,
    observe: (event) => {
      if (event.kind === "processor.output") names.push(...event.invocations.map((invocation) => invocation.name))
    },
  })
  machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))

  const run = await machine.run(8)

  assert.equal(run.steps, 4)
  assert.equal(machine.terminal, true)
  assert.deepEqual(names, ["spawn", "stdin", "stop"])
  assert.equal(launches.length, 1)
  assert.match(launches[0] as string, /^[0-9a-f]{64}:0$/)
  assert.deepEqual(process.writes.map((bytes) => decoder.decode(bytes)), ["payload"])
  await tools.shutdown()
})

test("one native batch waits for both a context frame and a world tool", async () => {
  const process = new Process()
  const tools = new ComputerTools({ spawn: () => Promise.resolve(process) }, 1_024)
  const source = volatileMemory()
  const executor = source.append(executorData("model"), [])
  const childEntry = source.append(encoder.encode("CHILD"), [])
  const childEdges = edgeSet([executor, childEntry])
  const child = source.append(contextDescriptorData(
    { name: "child", description: "child", parameters: schema },
    childEdges.findIndex((edge) => edge.equals(executor)),
    childEdges.findIndex((edge) => edge.equals(childEntry)),
  ), childEdges)
  const rootEntry = source.append(encoder.encode("ROOT"), [])
  const rootEdges = edgeSet([executor, rootEntry, child])
  const root = source.append(contextDescriptorData(
    { name: "root", description: "root", parameters: schema },
    rootEdges.findIndex((edge) => edge.equals(executor)),
    rootEdges.findIndex((edge) => edge.equals(rootEntry)),
  ), rootEdges)
  const rootContexts: Context[] = []
  const model: Model = {
    generate: async (context) => {
      if (context.entry === "CHILD") {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return ScriptedModel.say("child done")
      }
      rootContexts.push(context)
      if (context.messages.filter((message) => message.role === "tool").length === 0) {
        return ScriptedModel.bundle({ tool: "child", args: {} }, { tool: "spawn", args: { command: "worker", waitMs: 100 } })
      }
      return ScriptedModel.say("root done")
    },
  }
  const memory = volatileMemory()
  const transitions: string[] = []
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    executors: [new ModelExecutor(() => model)],
    tools: tools.tools,
    observe: (event) => { if (event.kind === "machine.head") transitions.push(event.transition) },
  })
  machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))

  const run = await machine.run(6)

  assert.equal(run.steps, 3)
  assert.equal(rootContexts.length, 2)
  assert.equal(rootContexts[1]?.messages.filter((message) => message.role === "tool").length, 2)
  assert.ok(transitions.includes("result"))
  assert.ok(transitions.includes("join"))
  await tools.shutdown()
})

test("raw call addresses a connected tool without opening a frame", async () => {
  const source = volatileMemory()
  const definition = { name: "echo", description: "return the argument", parameters: schema }
  const toolAddress = source.append(toolDefinitionData(definition), [])
  const argument = source.append(encodeJson({ value: 7 }), [])
  const executor = source.append(executorData("model"), [])
  const entry = source.append(encoder.encode(`ECHO ${toolAddress} ${argument}`), [toolAddress, argument])
  const rootEdges = edgeSet([executor, entry])
  const root = source.append(contextDescriptorData(
    { name: "root", description: "root", parameters: schema },
    rootEdges.findIndex((edge) => edge.equals(executor)),
    rootEdges.findIndex((edge) => edge.equals(entry)),
  ), rootEdges)
  let invokedArgument: string | undefined
  const echo: Tool = {
    definition,
    encode: () => { throw new Error("named projection was not expected") },
    project: (held) => decodeArgument(held, "echo"),
    execute: (_memory, invocation) => {
      invokedArgument = invocation.argument.toString()
      return Promise.resolve(invocation.argument)
    },
  }
  const model = new ScriptedModel([
    ScriptedModel.call("call", { tool: toolAddress.toString(), argument: argument.toString() }),
    ScriptedModel.say("done"),
  ])
  const memory = volatileMemory()
  const transitions: string[] = []
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    executors: [new ModelExecutor(() => model)],
    tools: [echo],
    observe: (event) => { if (event.kind === "machine.head") transitions.push(event.transition) },
  })
  machine.start(exportBundle(source, root), memory.append(encodeJson({}), []))

  await machine.run(3)

  assert.equal(machine.terminal, true)
  assert.equal(invokedArgument, argument.toString())
  assert.equal(memory.get(new Block(encodeJson({ tool: toolAddress.toString(), argument: argument.toString() }), [toolAddress, argument]).address), undefined)
  const replayed = model.contexts[1]?.messages.find((message) => message.role === "assistant" && message.calls !== undefined)
  const replayedCall = replayed?.role === "assistant" ? replayed.calls?.[0] : undefined
  assert.deepEqual(replayedCall === undefined ? undefined : { tool: replayedCall.tool, args: replayedCall.args }, { tool: "echo", args: { value: 7 } })
  assert.ok(transitions.includes("result"))
  assert.equal(transitions.includes("selection"), false)
  assert.equal(transitions.includes("join"), false)
})

test("Bash entry executes inside the invoked context frame", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-bash-frame-"))
  try {
    const source: SourceSet = new Map([
      ["root", {
        name: "root",
        description: "call code",
        parameters: schema,
        executor: "model",
        tools: ["code"],
        body: "ROOT",
      }],
      ["code", {
        name: "code",
        description: "execute code",
        parameters: schema,
        executor: "bash",
        tools: [],
        body: "input=$(cat)\nprintf 'CODE:%s' \"$input\"",
      }],
    ])
    const memory = volatileMemory()
    const model: Model = {
      generate: async (context) => {
        const result = context.messages.find((message) => message.role === "tool")
        if (result === undefined) return ScriptedModel.call("code", { token: "alpha" })
        assert.match(result.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join(""), /CODE:\{"token":"alpha"\}/)
        return ScriptedModel.say("DONE")
      },
    }
    const trace: string[] = []
    const machine = new Machine({
      memory,
      heads: new VolatileHead(),
      executors: [
        new ModelExecutor(() => model),
        new BashExecutor(memory, new HostComputer({ root: workspace, environment: {}, isolated: false }), 5_000, 4_096),
      ],
      observe: (event) => trace.push(event.kind),
    })
    machine.start(compileSeed(source, "root"), memory.append(encodeJson({}), []))

    const run = await machine.run(4)

    assert.equal(run.steps, 3)
    assert.equal(machine.terminal, true)
    assert.equal(trace.filter((kind) => kind === "processor.fork").length, 1)
    assert.equal(trace.filter((kind) => kind === "processor.join").length, 1)
    assert.equal(trace.filter((kind) => kind === "machine.executor").length, 3)
  } finally {
    rmSync(workspace, { recursive: true, force: true })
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
