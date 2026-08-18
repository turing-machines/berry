import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, PROCESS_TYPE, BLOB_TYPE } from "../../core/block.ts"
import type { Bytes, BlockId } from "../../core/codec.ts"
import { blobIdFromText } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import type { HeadName, ProcessId } from "../../core/names.ts"
import { fault, isFault } from "../../core/fault.ts"
import type { RecordCommit } from "../../core/store-model.ts"
import type { Process, ProcessEvent, Computer, Program, ProgramHome } from "../../ports/computer.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"
import { Head } from "../../machine/head.ts"
import { ProcessManager } from "../../machine/process-manager.ts"
import { buildRedactor } from "../../composition/redactor.ts"

const utf8 = new TextEncoder()
// the live tape's exact leak: a debugged `env` printed this value and it
// became an immutable block
const LIVE_KEY = "8d0c60222647abfe1d1d5b3ce7c84cc5e6ee8a30"
const LIVE_MARK = "[SERPER_API_KEY: 40 chars redacted]"
const provenance = { kind: "machine", data: null }
const main = headNameFrom("main")

class FakeProcess implements Process {
  private readonly queue: ProcessEvent[] = []
  private notify: (() => void) | undefined
  private ended = false

  emit(event: ProcessEvent): void {
    this.queue.push(event)
    this.notify?.()
  }

  endStream(): void {
    this.ended = true
    this.notify?.()
  }

  writeStdin(bytes: Bytes): Promise<number> {
    return Promise.resolve(bytes.byteLength)
  }

  async closeStdin(): Promise<void> {}

  async stop(): Promise<void> {}

  events(): AsyncIterable<ProcessEvent> {
    const self = this
    return (async function* () {
      for (;;) {
        while (self.queue.length > 0) {
          const event = self.queue.shift() as ProcessEvent
          yield event
          if (event.kind === "exit") return
        }
        if (self.ended) return
        await new Promise<void>((resolve) => {
          self.notify = resolve
        })
        self.notify = undefined
      }
    })()
  }
}

class FakeComputer implements Computer {
  readonly launches: { id: ProcessId; program: Program; args: readonly string[]; home: ProgramHome }[] = []
  readonly process = new FakeProcess()

  async spawn(id: ProcessId, program: Program, args: readonly string[], _signal: AbortSignal, home: ProgramHome): Promise<Process> {
    this.launches.push({ id, program, args, home })
    return this.process
  }
}

const rig = async (options?: Readonly<{ bridge?: boolean; redact?: boolean; launchWindowMs?: number }>) => {
  const blobs = new MemoryBlobs()
  const inner = new MemoryRecords(blobs)
  const commits: RecordCommit[] = []
  const records: RecordStore = {
    line: inner.line,
    snapshot: () => inner.snapshot(),
    commit: (change) => {
      commits.push(change)
      return inner.commit(change)
    },
  }
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "id" }] }, provenance, parents: [] })
  const call = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: "sys_spawn", input: {}, targets: {} },
    provenance,
    parents: [root.id],
  })
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, root.id)] })
  const computer = new FakeComputer()
  const woken: HeadName[] = []
  // §7.11 THE RECORD WAKES: the rig observes wakes the way Machine makes
  // them — derived from the commit's own HeadChanges, never a manager dep.
  const waking: typeof records = {
    line: records.line,
    snapshot: () => records.snapshot(),
    commit: async (change) => {
      await records.commit(change)
      for (const held of change.headChanges) woken.push(held.name)
    },
  }
  const manager = new ProcessManager({
    records: waking,
    blobs,
    computer,
    ...(options?.bridge === true ? { bridge: () => new LineBridge() } : {}),
    ...(options?.redact === true ? { redact: buildRedactor({ SERPER_API_KEY: LIVE_KEY }) } : {}),
    ...(options?.launchWindowMs === undefined ? {} : { launchWindowMs: options.launchWindowMs }),
    graceMs: 5,
  })
  const queue = async (): Promise<readonly BlockId[]> => {
    const state = (await records.snapshot()).head(main)
    assert.ok(state !== undefined)
    return state.inputQueue
  }
  const until = async (condition: () => Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 200; i += 1) {
      if (await condition()) return
      await sleepMs(2)
    }
    assert.fail("condition never held")
  }
  return { records, blobs, commits, computer, manager, call, woken, queue, until }
}

const payloadOf = async (records: RecordStore, id: BlockId): Promise<JsonValue> => {
  const block = (await records.snapshot()).block(id)
  assert.ok(block !== undefined)
  return block.payload
}

test("§11.1-2 launch mints the ProcessId before the start; a duplicate faults", async () => {
  const { computer, manager, call } = await rig()
  const id = await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, ["a"])
  assert.equal(id, processIdFor(main, call.id))
  // §11.3: a sys_spawn program lands on the workspace — the model's program, the model's manifest
  assert.deepEqual(computer.launches[0], { id, program: { bytes: utf8.encode("#!x") }, args: ["a"], home: "workspace" })
  await assert.rejects(manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, []), (e: unknown) => isFault(e) && e.fault.code === "process_duplicate")
})

test("§10.9 the live registry states id AND face — the program itself tells live instances apart, never a hash tail", async () => {
  // A live line spawned the same daemon twice, read two ids differing
  // only in a hash tail as one ("processes dedup"), and left an orphan
  // running; and a bare `#!/bin/sh` face would tell wrappers apart
  // exactly as badly — the face reaches past the shebang.
  const { computer, manager, call } = await rig()
  const id = await manager.launch(main, call.id, { bytes: utf8.encode('#!/bin/sh\nexec playwright-mcp "$@"') }, ["--headless"])
  assert.deepEqual(manager.liveFor(main), [{ process: id, face: '#!/bin/sh exec playwright-mcp "$@"' }])
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  for (let i = 0; i < 200 && manager.liveFor(main).length > 0; i += 1) await sleepMs(2)
  assert.deepEqual(manager.liveFor(main), []) // the face leaves with the session
})

test("§11.9 each decoded unit commits its block and the enqueue atomically, FIFO in observed order", async () => {
  const { records, commits, computer, manager, call, woken, queue, until } = await rig({ bridge: true })
  const id = await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  // §11.6: units of ONE event coalesce, so the FIFO witness spans two events
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("one\n") })
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("two\n") })
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await until(async () => (await queue()).length === 3)

  const landed = await queue()
  const payloads = await Promise.all(landed.map((block) => payloadOf(records, block)))
  assert.deepEqual(
    payloads.map((p) => (isJsonObject(p) ? p["part"] ?? p["event"] : p)),
    [{ kind: "text", text: "one" }, { kind: "text", text: "two" }, "exit"],
  )
  for (const commit of commits.slice(1)) {
    // §11.9: the process block and its enqueue are one commit
    const processBlocks = commit.blocks.filter((b) => b.type === PROCESS_TYPE)
    assert.equal(processBlocks.length, 1)
    assert.deepEqual(commit.headChanges.map((c) => c.enqueued).flat(), processBlocks.map((b) => b.id))
  }
  assert.deepEqual(woken, [main, main, main]) // §7.5: delivery wakes the target
  assert.equal(payloads.every((p) => isJsonObject(p) && p["process"] === id), true)
})

test("§11.5 alive is a fact, not a hope: a launch death lands before the spawn settles; a survivor settles at the window", async () => {
  // The live gap exactly: a bare spawn ack settled, the crash landed a
  // pass later, and the model narrated success over a corpse between.
  const dead = await rig({ bridge: true, launchWindowMs: 5000 })
  dead.computer.process.emit({ kind: "stderr", bytes: utf8.encode("boom\n") })
  dead.computer.process.emit({ kind: "exit", code: 1, signal: null })
  await dead.manager.launch(main, dead.call.id, { bytes: utf8.encode("#!x") }, [])
  // the view that answers the ack already holds the death, durable and enqueued
  const landed = await dead.queue()
  const payloads = await Promise.all(landed.map((block) => payloadOf(dead.records, block)))
  assert.deepEqual(
    payloads.map((p) => (isJsonObject(p) ? p["event"] : p)),
    ["stderr", "exit"],
  )

  const alive = await rig({ bridge: true, launchWindowMs: 50 })
  const started = Date.now()
  await alive.manager.launch(main, alive.call.id, { bytes: utf8.encode("#!x") }, [])
  assert.ok(Date.now() - started >= 40) // the watch was kept, not skipped
  assert.deepEqual(await alive.queue(), []) // a survivor has nothing to land
})

test("§11.7 bytes take the blob-first path: descriptor committed before the referencing block", async () => {
  const { records, blobs, commits, computer, manager, call, queue, until } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  const raw = new Uint8Array([0xff, 0x00, 0x01])
  computer.process.emit({ kind: "stdout", bytes: raw })
  await until(async () => (await queue()).length === 1)

  const delivery = commits.at(-1)
  assert.ok(delivery !== undefined)
  assert.deepEqual(delivery.blocks.map((b) => b.type), [BLOB_TYPE, PROCESS_TYPE])
  const descriptor = delivery.blocks[0]
  const record = delivery.blocks[1]
  assert.ok(descriptor !== undefined && record !== undefined)
  const payload = await payloadOf(records, record.id)
  assert.ok(isJsonObject(payload))
  assert.deepEqual(payload["part"], { kind: "block", block: descriptor.id })
  assert.ok(isJsonObject(descriptor.payload))
  assert.equal(descriptor.payload["mediaType"], "application/octet-stream") // §11.7: the sink never sniffs
  const bytes = await blobs.get(blobIdFromText(descriptor.payload["blob"] as string))
  assert.deepEqual(bytes, raw)
})

test("§11.16 a secret value is never a block: every frame kind passes the redactor at the one record door", async () => {
  const { records, computer, manager, call, queue, until } = await rig({ bridge: true, redact: true })
  await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  computer.process.emit({ kind: "stdout", bytes: utf8.encode(`SERPER_API_KEY=${LIVE_KEY}\n`) })
  await until(async () => (await queue()).length === 1)
  const landed = await queue()
  const first = landed[0]
  assert.ok(first !== undefined)
  const payload = await payloadOf(records, first)
  assert.ok(isJsonObject(payload))
  // the mark is evidence, never absence: name and count, no bytes
  assert.deepEqual(payload["part"], { kind: "text", text: `SERPER_API_KEY=${LIVE_MARK}` })

  // bytes take the blob-first path and scrub byte-exact before the put
  const raw = await rig({ redact: true })
  await raw.manager.launch(main, raw.call.id, { bytes: utf8.encode("#!x") }, [])
  raw.computer.process.emit({ kind: "stdout", bytes: utf8.encode(`key=${LIVE_KEY}`) })
  await raw.until(async () => (await raw.queue()).length === 1)
  const delivery = raw.commits.at(-1)
  assert.ok(delivery !== undefined)
  const descriptor = delivery.blocks[0]
  assert.ok(descriptor !== undefined && isJsonObject(descriptor.payload))
  const bytes = await raw.blobs.get(blobIdFromText(descriptor.payload["blob"] as string))
  assert.ok(bytes !== undefined)
  assert.equal(new TextDecoder().decode(bytes), `key=${LIVE_MARK}`)
  assert.equal(descriptor.payload["size"], utf8.encode(`key=${LIVE_MARK}`).byteLength) // the descriptor states the stored size
})

test("§11.1 the id becomes unavailable after its terminal record and never resolves again — and the refusal answers from the register, never a bare dead end", async () => {
  const { computer, manager, call, queue, until } = await rig()
  const id = await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  assert.ok(manager.active(id) !== undefined)
  assert.equal(manager.hasActiveFor(main), true) // §6.7: the owning Head cannot close while this holds
  assert.equal(manager.hasActiveFor(headNameFrom("other")), false)
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await until(async () => (await queue()).length === 1)
  await until(async () => manager.active(id) === undefined)
  // The live tape: a model stopped a bridge that had already exited and
  // read back nothing but the id it had just typed — the fault now
  // states the hint and the head's live register.
  await assert.rejects(manager.write(id, utf8.encode("x"), new AbortController().signal), (e: unknown) => {
    assert.ok(isFault(e) && e.fault.code === "process_unknown")
    const detail = e.fault.detail as { live: unknown[]; hint: string }
    assert.deepEqual(detail.live, []) // nothing lives — stated, not implied
    assert.ok(detail.hint.includes("already ended"), "the dead id is explained")
    return true
  })
  // §15.6/§6.7 THE FORK OF STOP: stop ENSURES not-running — a lived id
  // (its launching call stands in the record) that left the register
  // is already the ensured state, a fact and never a fault; only an id
  // the record never saw refuses (the §11.1 teaching stands below).
  assert.equal(await manager.stop(id), "gone")
})

test("§11.1/§17 Priors 3 an unknown id's refusal lists the head's LIVE processes with their faces — the right target is in the fault", async () => {
  const { computer, manager, call } = await rig()
  const id = await manager.launch(main, call.id, { bytes: utf8.encode("#!/bin/sh\nexec server") }, [])
  const dead = processIdFor(main, (call.id.slice(0, -8) + "00000000") as BlockId)
  await assert.rejects(manager.stop(dead), (e: unknown) => {
    assert.ok(isFault(e) && e.fault.code === "process_unknown")
    const detail = e.fault.detail as { live: readonly { process: string; face: string }[] }
    assert.deepEqual(detail.live, [{ process: id, face: "#!/bin/sh exec server" }])
    return true
  })
  computer.process.emit({ kind: "exit", code: 0, signal: null })
})

test("§11.4 a drain that ends without exit records lost", async () => {
  const { records, computer, manager, call, queue, until } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  computer.process.endStream()
  await until(async () => (await queue()).length === 1)
  const landed = await queue()
  const first = landed[0]
  assert.ok(first !== undefined)
  const payload = await payloadOf(records, first)
  assert.ok(isJsonObject(payload))
  assert.equal(payload["event"], "lost")
})

test("§6.7/§14.12 delivery to a closed head lands as unattached evidence and asks the orphan to stop — nothing is silently lost", async () => {
  const { records, commits, computer, manager, call, queue, until } = await rig({ bridge: true })
  await manager.launch(main, call.id, { bytes: utf8.encode("#!/bin/fake") }, [])
  // the owner closes under the live session
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: [], headChanges: [new Head(state).advance(state.tip, 0, [], true)] })
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("orphan frame\n") })
  // the frame's record still commits — evidence parented to its call, no enqueue
  await until(async () =>
    commits.some((c) =>
      c.headChanges.length === 0 &&
      c.blocks.some((b) => b.type === PROCESS_TYPE && isJsonObject(b.payload) && JSON.stringify(b.payload).includes("orphan frame")),
    ),
  )
  assert.deepEqual(await queue(), []) // the closed head’s queue never gained an entry
  // the orphaned process was asked to stop; its exit record lands the same way
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await until(async () =>
    commits.some((c) => c.blocks.some((b) => b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "exit")),
  )
})

test("§11.7 the inline ceiling: text over it is bytes, and identical output collapses into one blob across records", async () => {
  // the live record: a failing program re-run four times recorded four
  // inline copies of one 39 KB error page — over the ceiling the bytes
  // go blob-first, and content addressing meters the repetition
  const { records, computer, manager, call, queue, until } = await rig({ bridge: true })
  await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  const page = "e".repeat(10_000) // over the 8 KiB default, far under the codec bound
  computer.process.emit({ kind: "stdout", bytes: utf8.encode(`${page}\n`) })
  computer.process.emit({ kind: "stderr", bytes: utf8.encode(`${page}\n`) })
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await until(async () => (await queue()).length === 3)
  const landed = await queue()
  const partOf = async (id: BlockId): Promise<string> => {
    const payload = await payloadOf(records, id)
    assert.ok(isJsonObject(payload) && isJsonObject(payload["part"]) && payload["part"]["kind"] === "block")
    return payload["part"]["block"] as string
  }
  const viaStdout = await partOf(landed[0] as BlockId)
  const viaStderr = await partOf(landed[1] as BlockId)
  assert.equal(viaStdout, viaStderr, "two records, one descriptor — §17 Priors 5 at the byte plane")
})

test("§11.7 an oversized text frame lands blob-first and the session stays healthy", async () => {
  const { records, blobs, computer, manager, call, queue, until } = await rig({ bridge: true })
  await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  const big = "x".repeat(300_000) // past the codec's encoded-block bound
  computer.process.emit({ kind: "stdout", bytes: utf8.encode(`${big}\n`) })
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await until(async () => (await queue()).length === 2) // the frame AND the exit — the drain never died at the block bound
  const landed = await queue()
  const payload = await payloadOf(records, landed[0] as BlockId)
  assert.ok(isJsonObject(payload) && isJsonObject(payload["part"]))
  assert.equal(payload["part"]["kind"], "block") // §11.7: oversized bytes are blob-first
  const descriptor = (await records.snapshot()).block(payload["part"]["block"] as BlockId)
  assert.ok(descriptor !== undefined && isJsonObject(descriptor.payload))
  assert.equal(descriptor.payload["mediaType"], "text/plain")
  const bytes = await blobs.get(blobIdFromText(descriptor.payload["blob"] as string))
  assert.ok(bytes !== undefined)
  assert.equal(new TextDecoder().decode(bytes), big)
})

test("§11.12 the detach flip serializes with the sink: a unit mid-commit at the wall lands exactly once, never lost", async () => {
  const blobs = new MemoryBlobs()
  const inner = new MemoryRecords(blobs)
  let gate: Promise<void> | undefined
  const records: RecordStore = {
    line: inner.line,
    snapshot: () => inner.snapshot(),
    commit: async (change) => {
      if (gate !== undefined && change.headChanges.length === 0 && change.blocks.some((b) => b.type === PROCESS_TYPE)) {
        const held = gate
        gate = undefined
        await held // the bounded sink's commit is in flight right now
      }
      return inner.commit(change)
    },
  }
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "id" }] }, provenance, parents: [] })
  const call = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: "sys_spawn", input: {}, targets: {} },
    provenance,
    parents: [root.id],
  })
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, root.id)] })
  const computer = new FakeComputer()
  const manager = new ProcessManager({ records, blobs, computer, bridge: () => new LineBridge(), graceMs: 5 })
  const run = await manager.launchBounded(main, call.id, { bytes: utf8.encode("#!x") })
  assert.equal(computer.launches[0]?.home, "isolated") // §11.3: a tool body is the machine's hands
  let release!: () => void
  gate = new Promise((resolve) => {
    release = resolve
  })
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("mid-commit\n") })
  for (let i = 0; i < 200 && gate !== undefined; i += 1) await sleepMs(2) // the sink entered the held commit
  assert.equal(gate, undefined)
  const detaching = run.detach()
  const raced = await Promise.race([detaching.then(() => "flipped"), sleepMs(30).then(() => "waiting")])
  assert.equal(raced, "waiting") // §11.12: the flip waits for the in-flight unit
  release()
  await detaching
  assert.equal(run.collected().length, 1) // the mid-commit unit landed in the snapshot…
  // …and only the frames AFTER the flip take the persistent path
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("after\n") })
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  const queued = async () => {
    const state = (await records.snapshot()).head(main)
    assert.ok(state !== undefined)
    return state.inputQueue
  }
  for (let i = 0; i < 200 && (await queued()).length < 2; i += 1) await sleepMs(2)
  const landed = await Promise.all((await queued()).map((id) => payloadOf(records, id)))
  assert.equal(landed.length, 2) // "after" and the exit — the mid-commit frame was never delivered twice
  assert.ok(!landed.some((p) => JSON.stringify(p).includes("mid-commit")))
})

test("§11.9 fence congestion never marks a live session lost: the delivery retries past any fixed bound", async () => {
  const blobs = new MemoryBlobs()
  const inner = new MemoryRecords(blobs)
  let losses = 0
  const records: RecordStore = {
    line: inner.line,
    snapshot: () => inner.snapshot(),
    commit: async (change) => {
      // twelve losses — past the old bound of eight that once buried a
      // healthy daemon as lost
      if (losses < 12 && change.headChanges.some((c) => c.enqueued.length > 0)) {
        losses += 1
        throw fault("head_fence_lost", { head: main })
      }
      return inner.commit(change)
    },
  }
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "id" }] }, provenance, parents: [] })
  const call = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: "sys_spawn", input: {}, targets: {} },
    provenance,
    parents: [root.id],
  })
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, root.id)] })
  const computer = new FakeComputer()
  const manager = new ProcessManager({ records, blobs, computer, bridge: () => new LineBridge(), graceMs: 5 })
  await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("steady\n") })
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  const queued = async () => {
    const state = (await records.snapshot()).head(main)
    assert.ok(state !== undefined)
    return state.inputQueue
  }
  for (let i = 0; i < 1000 && (await queued()).length < 2; i += 1) await sleepMs(5)
  const landed = await Promise.all((await queued()).map((id) => payloadOf(records, id)))
  assert.equal(landed.length, 2)
  assert.ok(losses >= 12)
  assert.ok(isJsonObject(landed[1]))
  assert.equal(landed[1]["event"], "exit") // the session stayed healthy to its recorded exit — never lost
})

test("§11.13 a muted revived session speaks into the GRAPH alone — no input, no feed, no wake — until the owner's next pass hears it", async () => {
  const { records, computer, manager, call, woken, queue, until } = await rig({ bridge: true })
  await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [], { revived: true })
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("ready\n") })
  const inGraph = async (needle: string): Promise<boolean> => {
    const at = await records.snapshot()
    return [...at.blockIds()].some((held) => JSON.stringify(at.block(held)?.payload ?? null).includes(needle))
  }
  await until(async () => inGraph("ready"))
  // The record holds it — the graph tab shows boot; the head's input
  // and the chat feed hold NOTHING, and nobody is woken. A fixed
  // window died live (npx cold start outlived it); quiet enqueueing
  // died next (the backlog still dumped into the feed later).
  assert.deepEqual(await queue(), [])
  assert.deepEqual(woken, [])
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("still booting\n") })
  await until(async () => inGraph("still booting"))
  assert.deepEqual(await queue(), [], "however late the boot line lands, it is still the boot")
  // The owner's pass heard the head — the daemon is a live voice again.
  manager.heard(main)
  computer.process.emit({ kind: "stdout", bytes: utf8.encode("tick\n") })
  await until(async () => (await queue()).length === 1)
  assert.deepEqual(woken, [main])
})

test("§11.13 shutdown suspends a persistent session — the drain records suspended, never an exit", async () => {
  // The live scenario: a hello-world server was running, the dev machine
  // took Ctrl+C, and after restart the process was simply gone — a pause
  // must be recorded as a pause, so boot can revive the service.
  const { records, computer, manager, call, woken, queue, until } = await rig({ bridge: true })
  const id = await manager.launch(main, call.id, { bytes: utf8.encode("#!x") }, [])
  const done = manager.shutdown()
  computer.process.emit({ kind: "exit", code: null, signal: "SIGTERM" })
  await done
  // §11.13: the pause is GRAPH evidence — never the head's input, and
  // nobody is woken; boot reads it from the store.
  await until(async () => {
    const at = await records.snapshot()
    return [...at.blockIds()].some((held) => {
      const payload = at.block(held)?.payload
      return isJsonObject(payload) && payload["event"] === "suspended" && payload["process"] === id
    })
  })
  assert.deepEqual(await queue(), [])
  assert.deepEqual(woken, [])
})

test("§11.13 a spawn refusal leaves no muted ghost — the failed revival's id stays loud", async () => {
  const { records, blobs, call } = await rig()
  const refusing: Computer = {
    spawn: async () => {
      throw fault("computer_refused", { detail: "no such interpreter" })
    },
  }
  const manager = new ProcessManager({ records, blobs, computer: refusing })
  const id = processIdFor(main, call.id)
  await assert.rejects(
    manager.launch(main, call.id, { bytes: new TextEncoder().encode("#!/bin/fake\n") }, [], { revived: true }),
    (e: unknown) => isFault(e) && e.fault.code === "computer_refused",
  )
  // Without the cleanup the mute sat armed forever on an id that never
  // ran — quietEntry() would then read a LATER same-call frame as
  // housekeeping and boot would silently heal it out of the queue.
  assert.equal(manager.isQuiet(id), false)
})
