import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate as tick } from "node:timers/promises"
import { spawn } from "node:child_process"
import { Machine, type HeadStorage } from "../machine.ts"
import { World } from "../world/world.ts"
import { Memory } from "../memory/memory.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { FileHead, FileStorage } from "../adapters/storage/file-storage.ts"
import { FilePersistence } from "../adapters/storage/file-persistence.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { resultMessages } from "../scripts/eval-value.ts"

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

class HeldHead implements HeadStorage {
  readonly disk = new VolatileHead()
  gate: ReturnType<typeof deferred<void>> | undefined
  readonly attempts: { before: Address | undefined; after: Address }[] = []
  read() { return this.disk.read() }
  async compareExchange(before: Address | undefined, after: Address) {
    this.attempts.push({ before, after })
    const gate = this.gate
    this.gate = undefined
    if (gate) await gate.promise
    return this.disk.compareExchange(before, after)
  }
}

async function fixture(memory = volatileMemory(), heads: HeadStorage = new HeldHead(), tool?: Tool, generated?: () => void) {
  const toolAddress = tool ? appendValue(memory, tool.definition) : undefined
  const body = memory.append(Buffer.from("publication fixture"), [])
  const edges = edgeSet([body, ...(toolAddress ? [toolAddress] : [])])
  const descriptor = memory.append(contextDescriptorData({ name: "fixture", description: "fixture", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(body))), edges)
  let calls = 0
  const machine = new Machine({ memory, heads, resultBytes: 16000, ...(tool ? { tools: [tool] } : {}), model: () => ({ generate: async () => {
    calls++
    generated?.()
    return tool && calls === 1 ? ScriptedModel.call(tool.definition.name, {}) : ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, descriptor), appendValue(memory, {}))
  return { machine, memory, heads, calls: () => calls }
}

test("a publication waking after Machine leaves its scheduler is consumed before the shared World run settles", async t => {
  const f = await fixture(), world = new World(f.machine, { maxSteps: 4 })
  t.after(() => world.shutdown())
  const leaving = deferred<void>(), release = deferred<void>()
  const run = f.machine.run.bind(f.machine)
  let held = false
  f.machine.run = async (...args) => {
    const result = await run(...args)
    if (!held) { held = true; leaving.resolve(); await release.promise }
    return result
  }
  const shared = world.resume()
  await leaving.promise
  await world.publish("host:test", () => ({ value: appendValue(f.memory, { id: "late", proposal: "A useful next step" }), wake: true }))
  assert.equal(f.calls(), 1)
  assert.equal(world.resume(), shared)
  release.resolve()
  const result = await shared
  assert.equal(f.calls(), 2)
  assert.equal(world.status, "terminal")
  assert.equal(result.steps, 2)
})

test("queued inputs derive from the latest durable head and cannot publish or start inference early", async () => {
  const heads = new HeldHead(), f = await fixture(undefined, heads)
  const world = new World(f.machine, { maxSteps: 4 })
  const original = f.machine.head
  const notifications: Address[] = []
  f.machine.subscribe(head => notifications.push(head))
  const gate = heads.gate = deferred<void>()
  const first = world.accept([{ kind: "text", text: "first" }])
  const second = world.accept([{ kind: "text", text: "second" }])
  await tick()
  assert.ok(f.machine.head.equals(original))
  assert.equal(notifications.length, 0)
  assert.equal(f.calls(), 0)
  assert.equal(world.quiesce(), false)
  assert.equal(heads.attempts.length, 2, "only one successor is derived while its CAS waits")
  gate.resolve()
  const [a, b] = await Promise.all([first, second])
  assert.ok(heads.attempts[2]!.before?.equals(a))
  assert.ok(heads.attempts[2]!.after.equals(b))
  await world.resume()
  const words = JSON.stringify(world.compile())
  assert.match(words, /first/); assert.match(words, /second/)
  await world.shutdown()
})

test("shutdown awaits admitted input publication and retains its acknowledged head", async () => {
  const heads = new HeldHead(), f = await fixture(undefined, heads)
  const world = new World(f.machine, { maxSteps: 4 })
  const gate = heads.gate = deferred<void>()
  const accepted = world.accept([{ kind: "text", text: "survives shutdown" }])
  let stopped = false
  const shutdown = world.shutdown().then(() => { stopped = true })
  await tick(); assert.equal(stopped, false)
  gate.resolve()
  const address = await accepted
  await shutdown
  assert.ok(heads.read()?.equals(address))
  assert.equal(f.calls(), 0)
  const recovered = new Machine({ memory: f.memory, heads, resultBytes: 16000, model: () => new ScriptedModel([]) })
  await recovered.start()
  assert.match(JSON.stringify(recovered.compile()), /survives shutdown/)
})

test("background acceptance waits for persistence, keeps attribution immutable and survives restart without inference", async () => {
  const heads = new HeldHead(), f = await fixture(undefined, heads)
  const world = new World(f.machine, { maxSteps: 4 })
  await world.resume()
  const before = f.machine.head
  const gate = heads.gate = deferred<void>()
  const origin = { via: "mail:inbox", from: "sender" }
  let acknowledged = false
  const accepted = world.accept([{ kind: "text", text: "passive mail" }], { origin, wake: false }).then(head => { acknowledged = true; return head })
  origin.from = "changed after admission"
  await tick()
  assert.equal(acknowledged, false)
  assert.ok(f.machine.head.equals(before))
  assert.equal(f.calls(), 1)
  assert.equal(world.quiesce(), false)
  gate.resolve()
  const delivered = await accepted
  assert.ok(heads.read()?.equals(delivered))
  assert.equal(world.status, "terminal")
  assert.equal(world.busy, false)
  await world.shutdown()
  let generated = 0
  const recovered = new Machine({ memory: f.memory, heads, resultBytes: 16000, model: () => ({ generate: async () => {
    generated++
    return ScriptedModel.say("Continued")
  } }) })
  await recovered.start()
  assert.equal((await recovered.run(4)).steps, 0)
  assert.equal(generated, 0)
  const evidence = recovered.compile().messages.find(message => message.wake === false)
  assert.deepEqual(evidence?.origin, { via: "mail:inbox", from: "sender" })
  await recovered.input([{ kind: "text", text: "timer fired" }], { origin: { via: "timer:reminder" } })
  await recovered.stop()
  const again = new Machine({ memory: f.memory, heads, resultBytes: 16000, model: () => ({ generate: async context => {
    generated++
    assert.match(JSON.stringify(context), /passive mail/)
    return ScriptedModel.say("Continued")
  } }) })
  await again.start()
  assert.equal(again.status, "ready", "activation survives loss of every transient scheduler notification")
  assert.equal((await again.run(4)).steps, 1)
  assert.equal(generated, 1)
  await again.stop()
})

test("failed background publication is never acknowledged and fences later input", async () => {
  const heads = new HeldHead(), f = await fixture(undefined, heads)
  const world = new World(f.machine, { maxSteps: 4 })
  const before = f.machine.head
  const gate = heads.gate = deferred<void>()
  const accepted = world.accept([{ kind: "text", text: "not committed" }], { wake: false })
  const refused = assert.rejects(accepted, /disk unavailable/)
  await tick()
  gate.reject(new Error("disk unavailable"))
  await refused
  assert.ok(f.machine.head.equals(before))
  assert.equal(f.calls(), 0)
  await assert.rejects(world.accept([{ kind: "text", text: "later input" }]), /disk unavailable/)
  await world.shutdown()
})

test("idle observers cannot park the gap between durable input and execution admission", async () => {
  const f = await fixture()
  const world = new World(f.machine, { maxSteps: 4 })
  let parkedBeforeInference = false
  world.subscribeActivity(busy => {
    if (!busy && f.calls() === 0) parkedBeforeInference = world.quiesce()
  })
  await world.accept([{ kind: "text", text: "must run" }])
  await world.resume()
  assert.equal(parkedBeforeInference, false)
  assert.equal(f.calls(), 1)
  await world.shutdown()
})

test("a failed output publication never dispatches its tool and fences later transitions", async () => {
  const heads = new HeldHead()
  let effects = 0
  const gate = deferred<void>()
  const f = await fixture(undefined, heads, {
    definition: { name: "effect", description: "fixture", parameters: { type: "object" } },
    execute: async memory => { effects++; return appendValue(memory, {}) },
  }, () => { heads.gate = gate })
  const running = f.machine.run(3)
  const rejected = assert.rejects(running, /disk failed/)
  await tick()
  assert.equal(effects, 0)
  const before = f.machine.head
  gate.reject(new Error("disk failed"))
  await rejected
  assert.ok(f.machine.head.equals(before))
  await assert.rejects(f.machine.input([{ kind: "text", text: "cannot bypass failure" }]), /disk failed/)
  assert.equal(effects, 0)
})

test("live persistence flushes working bytes before selecting a compatible durable head", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-publication-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const persistence = new FilePersistence(directory)
  const memory = new Memory(persistence.storage)
  const value = memory.append(Buffer.from("not yet published"), [])
  assert.equal(existsSync(join(directory, "blocks", value.toString())), false)
  const f = await fixture(memory, persistence.heads)
  assert.ok(new FileHead(directory).read()?.equals(f.machine.head))
  const disk = new Memory(new FileStorage(join(directory, "blocks")))
  assert.deepEqual(closure(disk, f.machine.head).map(block => block.address.toString()), closure(memory, f.machine.head).map(block => block.address.toString()))
  const old = f.machine.head
  const conflict = memory.append(Buffer.from("pending value"), [])
  writeFileSync(join(directory, "blocks", conflict.toString()), "corrupted occupied address")
  await assert.rejects(f.machine.input([{ kind: "data", address: conflict, mediaType: "text/plain" }]), /different bytes/)
  assert.ok(new FileHead(directory).read()?.equals(old))
  const recovered = new Machine({ memory: disk, heads: new FileHead(directory), resultBytes: 16000, model: () => new ScriptedModel([]) })
  await recovered.start()
  assert.ok(recovered.head.equals(old))
})

test("publication admission is bounded without discarding already admitted inputs", async () => {
  const heads = new HeldHead(), f = await fixture(undefined, heads)
  const gate = heads.gate = deferred<void>()
  const inputs = Array.from({ length: 128 }, (_, i) => f.machine.input([{ kind: "text", text: `input-${i}` }]))
  await assert.rejects(f.machine.input([{ kind: "text", text: "overloaded" }]), /admission is full/)
  gate.resolve()
  await Promise.all(inputs)
  const compiled = JSON.stringify(f.machine.compile())
  assert.match(compiled, /input-0/)
  assert.match(compiled, /input-127/)
  assert.doesNotMatch(compiled, /overloaded/)
  await f.machine.input([{ kind: "text", text: "capacity released" }])
})

test("competing physical publishers select exactly one complete closure and bound working bytes", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-cas-race-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const writers = [new FilePersistence(directory), new FilePersistence(directory)]
  const memories = writers.map(writer => new Memory(writer.storage))
  const heads = memories.map((memory, i) => memory.append(Buffer.from(`writer-${i}`), []))
  const results = await Promise.all(writers.map((writer, i) => writer.heads.compareExchange(undefined, heads[i]!)))
  assert.equal(results.filter(Boolean).length, 1)
  const disk = new Memory(new FileStorage(join(directory, "blocks")))
  const selected = new FileHead(directory).read()!
  assert.ok(selected.equals(heads[results.indexOf(true)]!))
  assert.equal(closure(disk, selected).length, 1)
  const bounded = new Memory(new FilePersistence(join(directory, "bounded"), { bufferBytes: 64 }).storage)
  assert.throws(() => bounded.append(new Uint8Array(128), []), /buffer capacity/)
})

test("abrupt process exit restores only a complete published head, including before its receipt returns", { timeout: 15000 }, async t => {
  for (const phase of ["working", "published"] as const) {
    const directory = mkdtempSync(join(tmpdir(), "berry-publication-crash-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const persistence = new FilePersistence(directory)
    const f = await fixture(new Memory(persistence.storage), persistence.heads)
    const before = f.machine.head
    const source = `
      import { FilePersistence } from ${JSON.stringify(new URL("../adapters/storage/file-persistence.ts", import.meta.url).href)}
      import { Memory } from ${JSON.stringify(new URL("../memory/memory.ts", import.meta.url).href)}
      import { Machine } from ${JSON.stringify(new URL("../machine.ts", import.meta.url).href)}
      const disk = new FilePersistence(process.argv[1])
      const memory = new Memory(disk.storage)
      const heads = { read: () => disk.heads.read(), compareExchange: async (before, after) => {
        await disk.heads.compareExchange(before, after)
        process.exit(23)
      } }
      const machine = new Machine({ memory, heads, resultBytes: 16000, model: () => { throw new Error('unused') } })
      await machine.start()
      if (process.argv[2] === 'working') {
        memory.append(Buffer.from('unselected working bytes'), [])
        process.exit(23)
      }
      await machine.input([{ kind: 'text', text: 'durable before receipt' }])
    `
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, directory, phase], { stdio: "pipe" })
    let stderr = ""
    child.stderr.on("data", bytes => { stderr += bytes.toString() })
    t.after(() => { if (child.exitCode === null) child.kill("SIGKILL") })
    const exit = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve) })
    assert.equal(exit, 23, stderr)
    const restored = new Machine({ memory: new Memory(new FileStorage(join(directory, "blocks"))), heads: new FileHead(directory), resultBytes: 16000, model: () => new ScriptedModel([]) })
    await restored.start()
    closure(new Memory(new FileStorage(join(directory, "blocks"))), restored.head)
    if (phase === "working") assert.ok(restored.head.equals(before))
    else assert.match(JSON.stringify(restored.compile()), /durable before receipt/)
  }
})

for (const scenario of ["chat", "parallel", "stopped"] as const) test(`SIGKILL recovery preserves accepted input and execution intent: ${scenario}`, { timeout: 15_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-execution-crash-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const disk = new FilePersistence(directory)
  const memory = new Memory(disk.storage)
  const descriptor = (name: string, tools: readonly Address[] = []) => {
    const body = memory.append(Buffer.from(name), [])
    const edges = edgeSet([body, ...tools])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" }, ...(name === "worker" ? { session: true as const } : {}) }, edges.findIndex(edge => edge.equals(body))), edges)
  }
  const worker = descriptor("worker"), root = descriptor("root", [worker])
  const initial = new Machine({ memory, heads: disk.heads, resultBytes: 16_000, model: () => new ScriptedModel([]) })
  await initial.start(exportBundle(memory, root), appendValue(memory, {}))
  await initial.stop()
  const module = (path: string) => JSON.stringify(new URL(path, import.meta.url).href)
  const source = `
    import { FilePersistence } from ${module("../adapters/storage/file-persistence.ts")}
    import { Memory } from ${module("../memory/memory.ts")}
    import { Address } from ${module("../memory/address.ts")}
    import { Machine } from ${module("../machine.ts")}
    import { World } from ${module("../world/world.ts")}
    import { appendValue } from ${module("../processor/invocation.ts")}
    const disk = new FilePersistence(process.argv[1])
    const memory = new Memory(disk.storage)
    const parallel = process.argv[2] === 'parallel'
    let started = 0, ready
    const admitted = new Promise(resolve => { ready = resolve })
    const machine = new Machine({ memory, heads: disk.heads, resultBytes: 16000, model: () => ({ generate: async (_context, signal) => {
      if (++started === (parallel ? 3 : 1)) ready()
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    } }) })
    await machine.start()
    const world = new World(machine, { maxSteps: 20 })
    await world.accept([{ kind: 'text', text: 'First accepted request' }], { inputId: 'first-request' })
    if (parallel) {
      await world.launch(Address.parse(process.argv[3]), appendValue(memory, { id: 1 }))
      await world.launch(Address.parse(process.argv[3]), appendValue(memory, { id: 2 }))
    }
    await admitted
    await world.accept([{ kind: 'text', text: 'Second accepted request' }], { inputId: 'second-request' })
    if (process.argv[2] === 'stopped') await world.interrupt()
    process.send({ head: world.head.toString(), started })
    setInterval(() => {}, 1000)
  `
  const child = spawn(process.execPath, ["--input-type=module", "-e", source, directory, scenario, worker.toString()], { stdio: ["ignore", "pipe", "pipe", "ipc"] })
  let stderr = ""
  child.stderr!.on("data", bytes => { stderr += bytes.toString() })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL") })
  const exited = new Promise<NodeJS.Signals | null>(resolve => child.once("exit", (_code, signal) => resolve(signal)))
  const accepted = await new Promise<{ head: string; started: number }>((resolve, reject) => {
    child.once("message", value => resolve(value as { head: string; started: number }))
    child.once("error", reject)
    child.once("exit", () => reject(new Error(`worker exited before acceptance: ${stderr}`)))
  })
  assert.equal(accepted.started, scenario === "parallel" ? 3 : 1)
  child.kill("SIGKILL")
  assert.equal(await exited, "SIGKILL")
  const restoredDisk = new FilePersistence(directory)
  const restoredMemory = new Memory(restoredDisk.storage)
  let rootTurns = 0, workers = 0
  const restored = new Machine({ memory: restoredMemory, heads: restoredDisk.heads, resultBytes: 16_000, model: target => ({ generate: async context => {
    if (target.equals(worker)) { workers++; return ScriptedModel.say(`Finished ${context.argument!.text}`) }
    rootTurns++
    assert.match(JSON.stringify(context), /First accepted request/)
    assert.match(JSON.stringify(context), /Second accepted request/)
    return ScriptedModel.say("Recovered reply")
  } }) })
  await restored.start()
  assert.equal(restored.head.toString(), accepted.head, "recovery starts from the acknowledged physical head")
  const world = new World(restored, { maxSteps: 20 })
  t.after(() => world.shutdown())
  await world.resumeSessions()
  assert.equal(workers, scenario === "parallel" ? 2 : 0)
  assert.equal(rootTurns > 0, scenario !== "stopped", "Stop survives restart; host failure resumes unanswered input")
  assert.equal(world.sessions().filter(session => session.status !== "terminal").length, 0)
  assert.equal(resultMessages(world.compile()).filter(message => message.role === "user").length, scenario === "parallel" ? 2 : 0)
  const head = world.head.toString(), turns = rootTurns
  await world.accept([{ kind: "text", text: "Second accepted request" }], { inputId: "second-request" })
  assert.equal(world.head.toString(), head, "retrying a lost receipt does not append or wake")
  await world.resumeSessions()
  assert.equal(rootTurns, turns, "repeated recovery does not repeat completed replies")
  assert.equal(world.trace().events.filter(({ event }) => event.kind === "input" && event.inputId === "second-request").length, 1)
})
