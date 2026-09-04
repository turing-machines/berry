import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CommandModel } from "../adapters/command-model.ts"
import { FileHead, FileStorage } from "../adapters/file-storage.ts"
import { OpenAIModel } from "../adapters/openai-model.ts"
import { OpenRouterModel } from "../adapters/openrouter-model.ts"
import { seed } from "../composition/seed.ts"
import { readSeedSource } from "../composition/source.ts"
import { link } from "../link.ts"
import { Machine, type HeadStorage, type MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { Memory, type ByteStorage, type MemoryTrace } from "../memory/memory.ts"
import type { Context, Generation, GenerationItem, Model } from "../processor/model.ts"
import { Processor, type ProcessorTrace } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { BerryServer } from "../server/server.ts"
import { World, type WorldTrace } from "../world/world.ts"
import type { ComputerLaunch } from "../world/computer.ts"

class ProbeStorage implements ByteStorage {
  readonly bytes = new Map<string, Uint8Array>()

  read(address: Address): Uint8Array | undefined {
    return this.bytes.get(address.toString())?.slice()
  }

  write(address: Address, bytes: Uint8Array): void {
    this.bytes.set(address.toString(), bytes.slice())
  }

  replace(address: Address, bytes: Uint8Array): void {
    this.bytes.set(address.toString(), bytes.slice())
  }
}

class ProbeHeads implements HeadStorage {
  head: Address | undefined

  read(): Address | undefined {
    return this.head
  }

  write(head: Address): void {
    this.head = head
  }
}

type Step = (context: Context) => readonly GenerationItem[] | Generation

class ScriptedModel implements Model {
  readonly contexts: Context[] = []
  readonly #steps: Step[]

  constructor(steps: readonly Step[]) {
    this.#steps = [...steps]
  }

  generate(context: Context): Promise<Generation> {
    this.contexts.push(context)
    const step = this.#steps.shift()
    if (step === undefined) throw new Error("scripted model has no next response")
    const result = step(context)
    if (!Array.isArray(result)) return Promise.resolve(result as Generation)
    return Promise.resolve({ items: result, finishReason: result.some((item) => item.kind === "call") ? "tool" : "stop" })
  }
}

const advance = async (processor: Processor, head: Address, model: Model): Promise<Address> => {
  const generation = await model.generate(processor.compile(head))
  return processor.step(head, generation)
}

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)
const resultMessages = (context: Context) => context.messages.filter((message) => message.role === "tool")
const messageText = (message: Context["messages"][number] | undefined): string => message?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""

const joinBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let cursor = 0
  for (const part of parts) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}

const bundleBlocks = (bundle: Uint8Array): readonly Uint8Array[] => {
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength)
  const blocks: Uint8Array[] = []
  let cursor = 0
  while (cursor < bundle.length) {
    assert.ok(cursor + 4 <= bundle.length)
    const size = view.getUint32(cursor)
    assert.ok(cursor + 4 + size <= bundle.length)
    blocks.push(bundle.slice(cursor, cursor + 4 + size))
    cursor += 4 + size
  }
  return blocks
}

type Case = Readonly<{ name: string; run: () => void | Promise<void> }>

const cases: readonly Case[] = [
  {
    name: "server-world-projection",
    run: async () => {
      const source = new Memory(new ProbeStorage())
      const root = link(source, { root: "root", units: new Map([["root", ["SERVER_SYSTEM"]]]) })
      const memory = new Memory(new ProbeStorage())
      const model = new ScriptedModel([() => [{ kind: "text", text: "SERVER_OK" }]])
      const machine = new Machine({ memory, heads: new ProbeHeads(), selectModel: () => model })
      machine.start(exportBundle(source, root))
      const world = new World(machine, { maxSteps: 2 })
      const server = new BerryServer({ world })
      await server.listen(0)
      try {
        const address = server.address()
        assert.ok(address !== undefined)
        const door = `http://127.0.0.1:${address.port}`
        const before = await (await fetch(`${door}/trace`)).json() as { head: string; terminal: boolean }
        assert.equal(before.head, world.head.toString())
        assert.equal(before.terminal, false)
        const contextResponse = await fetch(`${door}/compile`, { headers: { origin: "berry://app" } })
        assert.equal(contextResponse.status, 200)
        const context = await contextResponse.json() as { system: string; messages: unknown[] }
        assert.equal(context.system, "SERVER_SYSTEM")
        assert.equal(context.messages.length, 0)
        assert.equal((await fetch(`${door}/compile`, { headers: { origin: "berry://evil" } })).status, 403)
        const sent = await (await fetch(`${door}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: "RUN" }, { kind: "data", data: "AQID", mediaType: "image/png" }] }) })).json() as { head: string; steps: number }
        assert.equal(sent.steps, 1)
        assert.equal(sent.head, world.head.toString())
        const generatedFrom = model.contexts[0]?.messages[0]
        const data = generatedFrom?.role === "user" ? generatedFrom.content.find((part) => part.kind === "data") : undefined
        assert.ok(data?.kind === "data")
        assert.deepEqual(new Uint8Array(await (await fetch(`${door}/data?address=${data.address}`)).arrayBuffer()), bytes(1, 2, 3))
        const block = await (await fetch(`${door}/memory?address=${sent.head}`)).json() as { address: string; data: string; edges: string[] }
        assert.equal(block.address, sent.head)
        assert.ok(block.data.length > 0)
        assert.ok(block.edges.length > 0)
        const bundle = new Uint8Array(await (await fetch(`${door}/bundle`)).arrayBuffer())
        assert.ok(importBundle(new Memory(new ProbeStorage()), bundle).equals(world.head))
      } finally {
        await server.close()
        await world.shutdown()
      }
    },
  },
  {
    name: "seed-link-boundary",
    run: () => {
      const compiled = seed(readSeedSource(join(import.meta.dirname, "..", "seed")))
      const memory = new Memory(new ProbeStorage())
      const root = importBundle(memory, compiled.bundle)
      const command = compiled.programs.get("command")
      const workflow = compiled.programs.get("workflow")
      assert.ok(command !== undefined && workflow !== undefined)
      assert.equal(closure(memory, root).length, 16)
      const processor = new Processor(memory)
      const context = processor.compile(processor.boot(root))
      assert.ok(context.system.includes(command.toString()))
      assert.match(context.system, new RegExp(`workflow=${workflow} — Run the nested concurrent audit workflow`))
      assert.doesNotMatch(context.system, /description:|imports:/)
      assert.equal(context.addresses.size, 2)
      assert.ok(context.addresses.has(command.toString()))
    },
  },
  {
    name: "closed-call-host-gate",
    run: async () => {
      const source = new Memory(new ProbeStorage())
      const root = link(source, {
        root: "root",
        units: new Map([
          ["root", ["command=", { symbol: "command" }]],
          ["command", ["COMMAND_GATE"]],
        ]),
      })
      const gate = source.get(root)?.edges[0]
      assert.ok(gate !== undefined)
      const launches: ComputerLaunch[] = []
      const command = new CommandModel({
        computer: {
          spawn: (launch) => {
            launches.push(launch)
            return Promise.resolve({
              stop: () => Promise.resolve(),
              events: () => (async function* () {
                yield { kind: "stdout" as const, bytes: new TextEncoder().encode("COMMAND_OK\n") }
                yield { kind: "exit" as const, code: 0, signal: null }
              })(),
            })
          },
        },
        timeoutMs: 1_000,
        maxOutputBytes: 1_024,
      })
      const rootModel = new ScriptedModel([
        (context) => {
          assert.ok(context.addresses.has(gate.toString()))
          return [{ kind: "call", tool: "call", arguments: { system: gate.toString(), argument: { command: "printf COMMAND_OK" } } }]
        },
        (context) => {
          assert.match(messageText(context.messages.at(-1)), /434f4d4d414e445f4f4b0a/)
          return [{ kind: "text", text: "GATE_OK" }]
        },
      ])
      const memory = new Memory(new ProbeStorage())
      const machine = new Machine({
        memory,
        heads: new ProbeHeads(),
        selectModel: (system) => system.equals(gate) ? command : rootModel,
      })
      machine.start(exportBundle(source, root))
      const result = await machine.run(4)
      assert.equal(result.steps, 3)
      assert.equal(launches.length, 1)
      assert.equal(launches[0]?.command, "printf COMMAND_OK")
      assert.equal(readEvent(memory, result.head).kind, "output")
      machine.stop()
    },
  },
  {
    name: "openrouter-model-quirks",
    run: async () => {
      const requests: { url: string; body: Record<string, unknown> }[] = []
      let attempt = 0
      const transport = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        attempt += 1
        requests.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> })
        if (attempt === 1) return new Response(JSON.stringify({ error: { message: "transient", code: 502 } }), { status: 200, headers: { "content-type": "application/json" } })
        return new Response(JSON.stringify({
          choices: [{
            message: { content: "thinking", tool_calls: [{ id: "provider-call", type: "function", function: { name: "load", arguments: "{\"from\":\"abc\"}" } }] },
            finish_reason: "tool_calls",
          }],
        }), { status: 200, headers: { "content-type": "application/json" } })
      }) as typeof globalThis.fetch
      const model = new OpenRouterModel({
        key: "key",
        model: "minimax/minimax-m3",
        endpoint: "https://model.invalid/v1",
        maxOutput: 32,
        upstream: ["host"],
        maxAttempts: 2,
        timeoutMs: 1_000,
        fetch: transport,
      })
      const result = await model.generate({
        system: "SYSTEM",
        argument: { b: 2, a: 1 },
        messages: [
          { role: "assistant", content: [{ kind: "text", text: "OUTPUT" }], calls: [{ id: `${"a".repeat(64)}:0`, tool: "store", args: { data: "", edges: [] } }] },
          { role: "tool", call: `${"a".repeat(64)}:0`, value: "c".repeat(64), content: [{ kind: "text", text: "RESULT" }] },
        ],
        tools: [{ name: "load", description: "load", parameters: { anyOf: [{ enum: ["x"] }, { type: "number" }] } }],
        addresses: new Set(),
      })
      assert.equal(attempt, 2)
      assert.deepEqual(result, {
        items: [
          { kind: "text", text: "thinking" },
          { kind: "call", tool: "load", arguments: { from: "abc" } },
        ],
        finishReason: "tool",
      })
      assert.equal(requests[0]?.url, "https://model.invalid/v1/chat/completions")
      const body = requests[1]?.body
      assert.equal(body?.["model"], "minimax/minimax-m3")
      assert.deepEqual(body?.["provider"], { order: ["host"], allow_fallbacks: false })
      const rendered = body?.["messages"] as readonly Record<string, unknown>[]
      assert.equal(rendered[0]?.["content"], "SYSTEM\n\n---\nargument {\"a\":1,\"b\":2}")
      assert.deepEqual(rendered[1], {
        role: "assistant",
        content: "OUTPUT",
        tool_calls: [{ id: "call_0", type: "function", function: { name: "store", arguments: "{\"data\":\"\",\"edges\":[]}" } }],
      })
      assert.deepEqual(rendered[2], {
        role: "tool",
        tool_call_id: "call_0",
        content: `{\"content\":\"RESULT\",\"value\":\"${"c".repeat(64)}\"}`,
      })
      await assert.rejects(() => model.generate({
        system: "SYSTEM",
        messages: [{ role: "assistant", content: [], calls: [{ id: "request:0", tool: "load", args: { from: "abc" } }] }],
        tools: [],
        addresses: new Set(),
      }), /incomplete tool-call batch/)
      await model.generate({ system: "OPENING", messages: [], tools: [], addresses: new Set() })
      const opening = requests[2]?.body["messages"] as readonly Record<string, unknown>[]
      assert.equal(opening[0]?.["content"], "OPENING")
      assert.deepEqual(opening[1], { role: "user", content: "[]" })
    },
  },
  {
    name: "openai-model-wire",
    run: async () => {
      const requests: Record<string, unknown>[] = []
      const transport = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return new Response(JSON.stringify({ choices: [{ message: { content: "OPENAI_OK" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } })
      }) as typeof globalThis.fetch
      const model = new OpenAIModel({
        key: "key",
        model: "fixture",
        maxOutput: 64,
        reasoningEffort: "high",
        maxAttempts: 1,
        timeoutMs: 1_000,
        fetch: transport,
      })
      const result = await model.generate({ system: "SYSTEM", messages: [{ role: "user", content: [{ kind: "text", text: "RUN" }] }], tools: [], addresses: new Set() })
      assert.deepEqual(result, { items: [{ kind: "text", text: "OPENAI_OK" }], finishReason: "stop" })
      assert.equal(requests[0]?.["max_completion_tokens"], 64)
      assert.equal(requests[0]?.["max_tokens"], undefined)
      assert.equal(requests[0]?.["reasoning_effort"], "high")
      assert.equal(requests[0]?.["provider"], undefined)
      assert.deepEqual(requests[0]?.["messages"], [{ role: "system", content: "SYSTEM" }, { role: "user", content: "RUN" }])
    },
  },
  {
    name: "file-storage-and-head",
    run: () => {
      const directory = mkdtempSync(join(tmpdir(), "berry-core-"))
      try {
        const storage = new FileStorage(join(directory, "blocks"))
        const memory = new Memory(storage)
        const leaf = memory.append(bytes(1, 2, 3), [])
        const root = memory.append(bytes(4, 5), [leaf])
        const reopened = new Memory(new FileStorage(join(directory, "blocks")))
        assert.ok(reopened.get(root)?.address.equals(root))

        const heads = new FileHead(directory)
        assert.equal(heads.read(), undefined)
        heads.write(leaf)
        heads.write(root)
        assert.ok(new FileHead(directory).read()?.equals(root))
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  },
  {
    name: "memory-standing-integrity",
    run: () => {
      const trace: MemoryTrace[] = []
      const storage = new ProbeStorage()
      const memory = new Memory(storage, (event) => trace.push(event))
      const leaf = memory.append(bytes(1, 2, 3), [])
      assert.ok(memory.append(bytes(1, 2, 3), []).equals(leaf))
      const parent = memory.append(bytes(4), [leaf, leaf])
      assert.equal(memory.get(parent)?.edges.length, 1)
      const absent = Address.hash(bytes(99))
      assert.throws(() => memory.append(bytes(5), [absent]), /edge does not stand/)
      storage.replace(leaf, new Block(bytes(9), []).bytes())
      assert.throws(() => memory.get(leaf), /do not hash/)
      assert.ok(trace.some((event) => event.kind === "memory.append" && event.outcome === "existing"))
      assert.ok(trace.some((event) => event.kind === "memory.fault" && event.operation === "get"))
    },
  },
  {
    name: "bundle-adversarial",
    run: () => {
      const memory = new Memory(new ProbeStorage())
      const leaf = memory.append(bytes(10), [])
      const root = memory.append(bytes(20), [leaf])
      const bundle = exportBundle(memory, root)
      const importedMemory = new Memory(new ProbeStorage())
      const imported = importBundle(importedMemory, bundle)
      assert.ok(imported.equals(root))
      assert.deepEqual(exportBundle(importedMemory, imported), bundle)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), new Uint8Array()), /empty/)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), bundle.slice(0, -1)), /truncated/)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), joinBytes([bundle, bundle])), /repeats block/)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), joinBytes([...bundleBlocks(bundle)].reverse())), /precedes edge/)
      const otherMemory = new Memory(new ProbeStorage())
      const other = otherMemory.append(bytes(30), [])
      const outside = exportBundle(otherMemory, other)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), joinBytes([bundle, outside])), /outside the root closure/)
    },
  },
  {
    name: "linker-closure",
    run: () => {
      assert.throws(() => link(new Memory(new ProbeStorage()), { root: "root", units: new Map([["root", [{ symbol: "absent" }]]]) }), /unresolved symbol/)
      assert.throws(() => link(new Memory(new ProbeStorage()), { root: "a", units: new Map([["a", [{ symbol: "b" }]], ["b", [{ symbol: "a" }]]]) }), /cannot contain a reference cycle/)
      const memory = new Memory(new ProbeStorage())
      const root = link(memory, {
        root: "root",
        units: new Map([
          ["root", [{ symbol: "left" }, { symbol: "right" }]],
          ["left", ["left", { symbol: "shared" }]],
          ["right", ["right", { symbol: "shared" }]],
          ["shared", ["shared"]],
        ]),
      })
      const graph = closure(memory, root)
      assert.equal(graph.length, 4)
      const incoming = graph.flatMap((block) => block.edges.map(String)).filter((edge, _, all) => all.indexOf(edge) !== all.lastIndexOf(edge))
      assert.equal(new Set(incoming).size, 1)
    },
  },
  {
    name: "processor-frames-windows-and-arrival-join",
    run: async () => {
      const observations: (MemoryTrace | ProcessorTrace)[] = []
      const memory = new Memory(new ProbeStorage(), (event) => observations.push(event))
      const root = link(memory, {
        root: "root",
        units: new Map([
          ["root", ["child=", { symbol: "child" }]],
          ["child", ["child"]],
        ]),
      })
      const child = memory.get(root)?.edges[0]
      assert.ok(child !== undefined)
      const model = new ScriptedModel([
        (context) => {
          assert.equal(messageText(context.messages.at(-1)), "INHERITED_TOKEN")
          return [
            { kind: "call", tool: "load", arguments: { from: child.toString() } },
            { kind: "call", tool: "call", arguments: { system: child.toString(), base: "base", argument: { mode: "inherit" } } },
            { kind: "call", tool: "store", arguments: { data: "aa", edges: [child.toString()] } },
            { kind: "call", tool: "call", arguments: { system: child.toString(), base: "head", argument: { mode: "isolated" } } },
          ]
        },
        (context) => {
          assert.deepEqual(context.argument, { mode: "inherit" })
          assert.equal(messageText(context.messages.at(-1)), "INHERITED_TOKEN")
          return [{ kind: "text", text: "INHERITED_OK" }]
        },
        (context) => {
          assert.deepEqual(context.argument, { mode: "isolated" })
          assert.equal(context.messages.length, 0)
          return [{ kind: "text", text: "ISOLATED_OK" }]
        },
      ])
      const processor = new Processor(memory, (event) => observations.push(event))
      const boot = processor.boot(root)
      const initial = processor.input(boot, [{ kind: "text", text: "INHERITED_TOKEN" }])
      const caller = await advance(processor, initial, model)
      const receipts = line(memory, caller).flatMap(({ event }) => event.kind === "receipt" ? [event] : [])
      assert.equal(receipts.length, 2)
      assert.deepEqual(receipts.map((receipt) => {
        const frame = line(memory, receipt.frame).at(-1)?.event
        return frame?.kind === "frame" ? frame.slot : undefined
      }), [1, 3])
      const first = await advance(processor, receipts[0]!.frame, model)
      const second = await advance(processor, receipts[1]!.frame, model)
      assert.throws(() => processor.join(caller, receipts[0]!.frame), /not terminal/)
      assert.throws(() => processor.join(processor.boot(root), first), /does not contain the frame request/)
      const advanced = processor.input(caller, [{ kind: "text", text: "CALLER_ADVANCED" }])
      const joinedSecond = processor.join(advanced, second)
      const joinedFirst = processor.join(joinedSecond, first)
      assert.throws(() => processor.join(joinedFirst, second), /already has a result/)
      assert.ok(line(memory, joinedFirst).some(({ event }) => event.kind === "input" && event.content.some((part) => part.kind === "text" && part.text === "CALLER_ADVANCED")))
      assert.ok(observations.some((event) => event.kind === "processor.fork"))
      assert.ok(observations.some((event) => event.kind === "processor.join"))
      assert.ok(observations.some((event) => event.kind === "processor.fault"))
    },
  },
  {
    name: "machine-world-model-scheduling-and-restore",
    run: async () => {
      const source = new Memory(new ProbeStorage())
      const root = link(source, {
        root: "root",
        units: new Map([
          ["root", ["left=", { symbol: "left" }, "\nright=", { symbol: "right" }]],
          ["left", ["LEFT_SYSTEM"]],
          ["right", ["RIGHT_SYSTEM"]],
        ]),
      })
      const bundle = exportBundle(source, root)
      const memory = new Memory(new ProbeStorage())
      const heads = new ProbeHeads()
      const machineTrace: (MachineTrace | ProcessorTrace)[] = []
      const worldTrace: WorldTrace[] = []
      const rootModel = new ScriptedModel([
        (context) => {
          assert.equal(messageText(context.messages.at(-1)), "RUN")
          const systems = [...context.addresses].sort()
          assert.equal(systems.length, 2)
          return systems.map((system) => ({ kind: "call" as const, tool: "call", arguments: { system, base: "head" } }))
        },
        (context) => {
          assert.equal(resultMessages(context).length, 2)
          return [{ kind: "text", text: "ROOT_OK" }]
        },
      ])
      const taskContexts: Context[] = []
      const taskModel: Model = {
        generate: async (context) => {
          taskContexts.push(context)
          if (context.system === "LEFT_SYSTEM") {
            await new Promise((resolve) => setTimeout(resolve, 10))
            return { items: [{ kind: "text" as const, text: "LEFT_OK" }], finishReason: "stop" as const }
          }
          if (context.system === "RIGHT_SYSTEM") return { items: [{ kind: "text" as const, text: "RIGHT_OK" }], finishReason: "stop" as const }
          throw new Error(`unexpected task system: ${context.system}`)
        },
      }
      const selections: ReturnType<Processor["registers"]>[] = []
      const selectedSystems: Address[] = []
      const machine = new Machine({
        memory,
        heads,
        selectModel: (system, registers) => {
          selectedSystems.push(system)
          selections.push(registers)
          return registers.frame === undefined ? rootModel : taskModel
        },
        observe: (event) => machineTrace.push(event),
      })
      const started = machine.start(bundle, { channel: "dialogue" })
      const world = new World(machine, { maxSteps: 8, observe: (event) => worldTrace.push(event) })
      const result = await world.input([{ kind: "text", text: "RUN" }])
      assert.ok(machine.terminal)
      assert.ok(heads.head?.equals(result.head))
      assert.equal(result.steps, 4)
      assert.equal(rootModel.contexts.length, 2)
      assert.equal(taskContexts.length, 2)
      assert.equal(selections.filter((registers) => registers.frame !== undefined).length, 2)
      assert.ok(selections.every((registers) => registers.tag.equals(started.tag)))
      assert.ok(selectedSystems.some((system) => system.equals(root)))
      assert.equal(new Set(selectedSystems.map(String)).size, 3)
      const output = readEvent(memory, result.head)
      assert.equal(output.kind === "output" ? output.items.find((item) => item.kind === "text")?.text : undefined, "ROOT_OK")
      assert.ok(machineTrace.some((event) => event.kind === "machine.head" && event.transition === "join"))
      assert.ok(worldTrace.some((event) => event.kind === "world.run.end" && event.steps === 4))
      await world.shutdown()

      const restored = new Machine({ memory, heads, selectModel: () => rootModel })
      assert.ok(restored.start().head.equals(result.head))
      assert.ok(restored.terminal)
      restored.stop()
    },
  },
  {
    name: "world-input-supersedes-generation",
    run: async () => {
      const source = new Memory(new ProbeStorage())
      const root = link(source, { root: "root", units: new Map([["root", ["ROOT_SYSTEM"]]]) })
      const memory = new Memory(new ProbeStorage())
      const heads = new ProbeHeads()
      let entered!: () => void
      const generating = new Promise<void>((resolve) => { entered = resolve })
      let generations = 0
      const model: Model = {
        generate: (context, signal) => {
          generations += 1
          if (generations === 1) {
            entered()
            return new Promise((_resolve, reject) => {
              const abort = (): void => reject(signal?.reason)
              if (signal?.aborted === true) abort()
              else signal?.addEventListener("abort", abort, { once: true })
            })
          }
          assert.equal(messageText(context.messages.at(-1)), "SECOND")
          return Promise.resolve({ items: [{ kind: "text", text: "SECOND_OK" }], finishReason: "stop" })
        },
      }
      const machine = new Machine({ memory, heads, selectModel: () => model })
      machine.start(exportBundle(source, root))
      const trace: WorldTrace[] = []
      const world = new World(machine, { maxSteps: 4, observe: (event) => trace.push(event) })
      const first = world.resume()
      await generating
      const second = world.input([{ kind: "text", text: "SECOND" }])
      await assert.rejects(first, (error) => error instanceof DOMException && error.name === "AbortError")
      const result = await second
      assert.ok(machine.terminal)
      assert.equal(generations, 2)
      assert.ok(heads.head?.equals(result.head))
      assert.ok(trace.some((event) => event.kind === "world.interrupt" && event.active && event.cause === "input"))
      assert.equal(trace.some((event) => event.kind === "world.fault"), false)
      await world.shutdown()
    },
  },
  {
    name: "machine-fanout-drains-after-fault",
    run: async () => {
      const source = new Memory(new ProbeStorage())
      const root = link(source, {
        root: "root",
        units: new Map([
          ["root", ["left=", { symbol: "left" }, "\nright=", { symbol: "right" }]],
          ["left", ["LEFT_FAIL"]],
          ["right", ["RIGHT_WAIT"]],
        ]),
      })
      const memory = new Memory(new ProbeStorage())
      const heads = new ProbeHeads()
      const rootModel = new ScriptedModel([(context) => [...context.addresses].sort().map((system) => ({ kind: "call" as const, tool: "call", arguments: { system, base: "head" } }))])
      let siblingDrained = false
      const taskModel: Model = {
        generate: (context, signal) => {
          if (context.system === "LEFT_FAIL") return Promise.reject(new Error("left failed"))
          return new Promise((_resolve, reject) => {
            const abort = (): void => {
              siblingDrained = true
              reject(signal?.reason)
            }
            if (signal?.aborted === true) abort()
            else signal?.addEventListener("abort", abort, { once: true })
          })
        },
      }
      const machine = new Machine({ memory, heads, selectModel: (_system, registers) => registers.frame === undefined ? rootModel : taskModel })
      machine.start(exportBundle(source, root))
      await assert.rejects(() => machine.run(8), /left failed/)
      assert.equal(siblingDrained, true)
      machine.stop()
    },
  },
  {
    name: "machine-step-bound",
    run: async () => {
      const source = new Memory(new ProbeStorage())
      const root = link(source, { root: "root", units: new Map([["root", ["ROOT"]]]) })
      const memory = new Memory(new ProbeStorage())
      const model: Model = { generate: () => Promise.resolve({ items: [{ kind: "text", text: "MORE" }], finishReason: "limit" }) }
      const machine = new Machine({ memory, heads: new ProbeHeads(), selectModel: () => model })
      machine.start(exportBundle(source, root))
      await assert.rejects(() => machine.run(2), /exceeded 2 processor steps/)
      assert.equal(machine.terminal, false)
      machine.stop()
    },
  },
  {
    name: "processor-invisible-address",
    run: async () => {
      const observations: ProcessorTrace[] = []
      const memory = new Memory(new ProbeStorage())
      const root = link(memory, { root: "root", units: new Map([["root", ["root"]]]) })
      const invisible = Address.hash(bytes(77))
      const model = new ScriptedModel([() => [{ kind: "call", tool: "load", arguments: { from: invisible.toString() } }]])
      const processor = new Processor(memory, (event) => observations.push(event))
      const head = processor.boot(root)
      const before = closure(memory, head).length
      await assert.rejects(() => advance(processor, head, model), /not visible/)
      assert.equal(closure(memory, head).length, before)
      assert.ok(observations.some((event) => event.kind === "processor.fault" && event.transition === "step"))
    },
  },
  {
    name: "processor-provider-stop",
    run: async () => {
      const memory = new Memory(new ProbeStorage())
      const root = link(memory, { root: "root", units: new Map([["root", ["root"]]]) })
      const model = new ScriptedModel([
        () => ({ items: [{ kind: "text", text: "PARTIAL" }], finishReason: "limit" }),
        (context) => {
          assert.equal(messageText(context.messages.at(-1)), "PARTIAL")
          return { items: [{ kind: "text", text: "COMPLETE" }], finishReason: "stop" }
        },
      ])
      const processor = new Processor(memory)
      const partial = await advance(processor, processor.boot(root), model)
      const partialEvent = readEvent(memory, partial)
      assert.equal(partialEvent.kind === "output" ? partialEvent.finishReason : undefined, "limit")
      const complete = await advance(processor, partial, model)
      const completeEvent = readEvent(memory, complete)
      assert.equal(completeEvent.kind === "output" ? completeEvent.finishReason : undefined, "stop")
      assert.equal(model.contexts.length, 2)

      const childMemory = new Memory(new ProbeStorage())
      const parent = link(childMemory, { root: "root", units: new Map([["root", ["child=", { symbol: "child" }]], ["child", ["child"]]]) })
      const child = childMemory.get(parent)?.edges[0]
      assert.ok(child !== undefined)
      const inconsistent = new ScriptedModel([() => ({ items: [{ kind: "call", tool: "call", arguments: { system: child.toString(), base: "head" } }], finishReason: "stop" })])
      const guarded = new Processor(childMemory)
      await assert.rejects(() => advance(guarded, guarded.boot(parent), inconsistent), /finish reason stop has an instruction/)
    },
  },
]

let failed = false
for (const held of cases) {
  const started = Date.now()
  try {
    await held.run()
    console.log(JSON.stringify({ suite: "core", case: held.name, ok: true, milliseconds: Date.now() - started }))
  } catch (error) {
    failed = true
    console.log(JSON.stringify({ suite: "core", case: held.name, ok: false, milliseconds: Date.now() - started, error: error instanceof Error ? error.stack : String(error) }))
  }
}

console.log(JSON.stringify({ suite: "core", ok: !failed, cases: cases.length, passed: failed ? undefined : cases.length }))
if (failed) process.exitCode = 1
