import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import type { HeadName } from "../../core/names.ts"
import type { LiveByteEvent, LiveWire, Model, ModelContext, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { machineStorePair, SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { foldStoreView } from "../../core/store.ts"
import { StreamRegister } from "../../machine/display/stream.ts"
import { LivePump } from "../../machine/live.ts"

/**
 * ONE STEPPING MECHANISM (docs/LIVE.md): a streaming model's turn is
 * an ordinary pass — heads, trajectories, branches and merges are the
 * one machinery for every model; only the modalities differ. Witnessed
 * end to end: the sandwich births the head like any sub-agent, the
 * pass rides the standing wire, transcripts land as ordinary ingress
 * (ASR is the keyboard), TOOLS DISPATCH THROUGH THE ONE SETTLEMENT,
 * the daemon ends itself by the ordinary daemon law (final words and
 * sys_close together), and a dead vendor wire is invisible to the
 * machinery — the next pass reopens.
 */

const main = headNameFrom("main")
const LIVE_NAME = "workers/live-1"
const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block => Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })
const text = (t: string): ModelEvent => ({ kind: "text", delta: t })
const call = (index: number, tool: string, input: JsonValue): ModelEvent => ({ kind: "call", index, tool, inputDelta: JSON.stringify(input), tokens: 0 })
const end: ModelEvent = { kind: "end", carry: null, usage: null }

const until = async (condition: () => boolean | Promise<boolean>, ms = 5000): Promise<void> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise((tick) => setTimeout(tick, 10))
  }
  assert.fail("condition never held")
}

class ScriptedChat {
  private readonly passes: ModelEvent[][]
  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }
  generate(): AsyncIterable<ModelEvent> {
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

/** The scripted live model: each `turn` consumes one scripted event
 * list; the byte plane is test-pushed. */
class ScriptedLiveModel {
  turnScripts: ModelEvent[][] = []
  contexts: ModelContext[] = []
  turnContexts: ModelContext[] = []
  wires = 0
  inputBytes: Uint8Array[] = []
  private byteQueue: LiveByteEvent[] = []
  private byteWaiting: ((r: IteratorResult<LiveByteEvent>) => void) | undefined
  private byteEnded = false

  pushByte(event: LiveByteEvent): void {
    if (this.byteEnded) return
    if (event.kind === "end") this.byteEnded = true
    if (this.byteWaiting !== undefined) {
      const wake = this.byteWaiting
      this.byteWaiting = undefined
      wake({ value: event, done: false })
      return
    }
    this.byteQueue.push(event)
  }

  async live(_config: unknown, context: ModelContext, _signal: AbortSignal): Promise<LiveWire> {
    this.contexts.push(context)
    this.wires += 1
    this.byteEnded = false
    this.byteQueue = []
    return {
      rate: { input: 16000, output: 24000 },
      input: (bytes) => this.inputBytes.push(bytes),
      events: {
        [Symbol.asyncIterator]: () => ({
          next: (): Promise<IteratorResult<LiveByteEvent>> => {
            const held = this.byteQueue.shift()
            if (held !== undefined) return Promise.resolve({ value: held, done: false })
            if (this.byteEnded) return Promise.resolve({ value: undefined as never, done: true })
            return new Promise((resolve) => {
              this.byteWaiting = resolve
            })
          },
        }),
      },
      turn: (turnContext) => {
        this.turnContexts.push(turnContext)
        const events = this.turnScripts.shift() ?? [end]
        return (async function* () {
          yield* events
        })()
      },
      close: () => this.pushByte({ kind: "end", cause: "stopped" }),
    }
  }
}

const rig = async (chatPasses: ModelEvent[][], turnScripts: ModelEvent[][]) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const chat = new ScriptedChat(chatPasses)
  const liveModel = new ScriptedLiveModel()
  liveModel.turnScripts = turnScripts
  const model: Model = {
    generate: () => chat.generate(),
    liveCapable: async (ref) => ref.provider === "live",
    live: (config, context, signal) => liveModel.live(config, context, signal),
  }
  let machine!: Machine
  const streams = new StreamRegister({ mint: () => `stream-token-${Math.random().toString(16).slice(2)}` })
  const pump = new LivePump({ records, model, streams, send: (to, block) => machine.send(to, block) })
  machine = new Machine({
    records,
    blobs,
    model,
    config: { model: { provider: "fake", model: "fake-1" } },
    providers: ["fake", "live"],
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    pump,
    baseDelayMs: 10,
    sleep: async () => {},
  })
  const root = msg({ role: "user", parts: [{ kind: "text", text: "genesis" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  await machine.start()
  const liveHead = headNameFrom(LIVE_NAME)
  const wordsOf = async (head: HeadName): Promise<readonly { role: string; text: string }[]> => {
    const at = await records.snapshot()
    const state = at.head(head)
    if (state === undefined) return []
    const out: { role: string; text: string }[] = []
    let cursor: BlockId | undefined = state.tip
    while (cursor !== undefined) {
      const block = at.block(cursor)
      if (block === undefined) break
      if (block.type === MESSAGE_TYPE) {
        const payload = block.payload as { role?: string; parts?: readonly { kind?: string; text?: string }[] }
        const held = (payload.parts ?? [])
          .map((part) => (part.kind === "text" ? (part.text ?? "") : ""))
          .filter((t) => t !== "")
          .join("\n")
        if (held !== "") out.push({ role: payload.role ?? "", text: held })
      }
      cursor = block.parents[0]
    }
    return out.reverse()
  }
  return { records, machine, pump, streams, liveModel, liveHead, wordsOf }
}

/** The spawner's one output — the taught sandwich, a sub-agent like
 * any other: only the model differs. */
const SPAWN_PASS: ModelEvent[] = [
  text("spawning the live line"),
  call(0, "sys_store", { key: "model/config", value: { model: { provider: "live", model: "scripted-live" } } }),
  call(1, "sys_run", { value: "You are the voice of this line.", input: "the opening ask", name: LIVE_NAME, daemon: true }),
  call(2, "sys_store", { key: "model/config", value: "" }),
  end,
]

test("a live turn IS a pass: the sandwich births an ordinary head, the pass rides the wire, the transcript lands as an assistant block, the door follows the modality", async () => {
  const { records, machine, streams, liveModel, liveHead, wordsOf } = await rig(
    [SPAWN_PASS, [text("line stands"), end]],
    [[text("hello — the line is open"), end]],
  )
  const ask = msg({ role: "user", parts: [{ kind: "text", text: "open the line" }] })
  await records.commit({ blocks: [ask], headChanges: [] })
  await machine.send(main, ask.id)
  await machine.quiesce()

  // The first pass on the live head ran through wire.turn — the one
  // stepper, no second mechanism.
  assert.equal(liveModel.wires, 1, "the standing wire opened with the first pass")
  assert.equal(liveModel.turnContexts.length, 1, "the pass rode wire.turn")
  assert.ok(JSON.stringify(liveModel.contexts[0]!.system).includes("You are the voice"), "the standing prompt is the session's instruction")
  const words = await wordsOf(liveHead)
  assert.ok(
    words.some((held) => held.role === "assistant" && held.text === "hello — the line is open"),
    "the turn settled as an ordinary assistant block",
  )
  assert.ok(streams.sessionOf(liveHead) !== undefined, "the stream door followed the modality — no flag asked")
  const state = (await records.snapshot()).head(liveHead)
  assert.equal(state?.status, "open", "the daemon serves on")
})

test("ASR is the keyboard: a settled input transcript rides ordinary ingress and the next pass answers it; TOOLS DISPATCH through the one settlement", async () => {
  const { records, machine, liveModel, liveHead, wordsOf } = await rig(
    [SPAWN_PASS, [text("line stands"), end], [text("took the hand"), end]],
    [
      [text("hello"), end],
      // The voice HANDS WORK with an ordinary systool — the exact
      // gap the second mechanism could never close.
      [text("handing this to the machine"), call(0, "sys_send", { to: "main", value: "the caller asked for three posters" }), end],
      [text("handed — anything else?"), end],
    ],
  )
  const ask = msg({ role: "user", parts: [{ kind: "text", text: "open the line" }] })
  await records.commit({ blocks: [ask], headChanges: [] })
  await machine.send(main, ask.id)
  await machine.quiesce()

  // The caller speaks: the byte plane settles a transcript — the pump
  // lands it as ordinary ingress, the head wakes, the pass answers.
  liveModel.pushByte({ kind: "transcript", text: "find me three posters" })
  await until(async () => {
    const at = await records.snapshot()
    return [...at.blockIds()].some((id) => JSON.stringify(at.block(id)?.payload ?? null).includes("find me three posters"))
  })
  await machine.quiesce()
  const words = await wordsOf(liveHead)
  assert.ok(words.some((held) => held.text.includes("handing this to the machine")), "the answering turn settled")
  // The sys_send dispatched through the ONE settlement — main heard it.
  await until(async () => {
    const at = await records.snapshot()
    const everyBlock = [...at.blockIds()].map((id) => JSON.stringify(at.block(id)?.payload ?? null))
    return everyBlock.some((payload) => payload.includes("three posters") && payload.includes("sys_send"))
  })
  await machine.quiesce()
  assert.ok(liveModel.turnContexts.length >= 2, "each answer is one ordinary pass")
})

test("the daemon ends itself by the ordinary daemon law — final words AND sys_close together; the pump severs plumbing when the scheduler says closed", async () => {
  const { records, machine, streams, liveModel, liveHead, wordsOf } = await rig(
    [SPAWN_PASS, [text("line stands"), end], [text("noted the closure"), end]],
    [
      [text("hello"), end],
      [text("goodbye — closing the line"), call(0, "sys_close", { head: LIVE_NAME }), end],
    ],
  )
  const ask = msg({ role: "user", parts: [{ kind: "text", text: "open the line" }] })
  await records.commit({ blocks: [ask], headChanges: [] })
  await machine.send(main, ask.id)
  await machine.quiesce()

  liveModel.pushByte({ kind: "transcript", text: "bye now" })
  await until(async () => (await records.snapshot()).head(liveHead)?.status === "closed")
  const words = await wordsOf(liveHead)
  assert.ok(words.some((held) => held.text.includes("goodbye — closing the line")), "the farewell settled as ordinary words")
  machine.wake(liveHead)
  await machine.quiesce()
  await until(() => streams.sessionOf(liveHead) === undefined)
  // The closure delivered by the ONE close mechanism — main's record
  // holds the evidence naming the closed head.
  const at = await records.snapshot()
  const everyBlock = [...at.blockIds()].map((id) => JSON.stringify(at.block(id)?.payload ?? null))
  assert.ok(everyBlock.some((payload) => payload.includes('"closed"') && payload.includes(LIVE_NAME)))
})

test("a dead vendor wire is invisible to the machinery: the pump drops it and the next pass reopens over the same record", async () => {
  const { records, machine, liveModel, liveHead, wordsOf } = await rig(
    [SPAWN_PASS, [text("line stands"), end]],
    [
      [text("hello"), end],
      [text("back again"), end],
    ],
  )
  const ask = msg({ role: "user", parts: [{ kind: "text", text: "open the line" }] })
  await records.commit({ blocks: [ask], headChanges: [] })
  await machine.send(main, ask.id)
  await machine.quiesce()
  assert.equal(liveModel.wires, 1)

  // The vendor leg dies; nothing lands, nothing closes.
  liveModel.pushByte({ kind: "end", cause: "wire" })
  await new Promise((tick) => setTimeout(tick, 50))
  assert.equal((await records.snapshot()).head(liveHead)?.status, "open", "a dead wire never closes a head")

  // New input: the ordinary wake reopens the wire and the pass rides it.
  const spoken = msg({ role: "user", parts: [{ kind: "text", text: "still there?" }] })
  await records.commit({ blocks: [spoken], headChanges: [] })
  await machine.send(liveHead, spoken.id)
  await machine.quiesce()
  assert.equal(liveModel.wires, 2, "the next pass reopened the standing wire")
  assert.ok((await wordsOf(liveHead)).some((held) => held.text === "back again"))
})

test("THE WIRE FOLLOWS THE BYTES: input arriving with no wire standing buffers and redials — a vendor that idles out a quiet session never strands a speaking client", async () => {
  // The witnessed class (live tape): the vendor closed a quiet session
  // seconds after the greeting; the door's input closure still pinned
  // the DEAD wire, every later byte poured into it, no transcript
  // could ever arrive, so no ingress, no pass, no reopen — a total
  // deadlock the caller heard as a line gone silent forever.
  const { machine, records, streams, liveModel, liveHead } = await rig(
    [SPAWN_PASS, [text("line stands"), end]],
    [
      [text("hello"), end],
      [end],
    ],
  )
  const ask = msg({ role: "user", parts: [{ kind: "text", text: "open the line" }] })
  await records.commit({ blocks: [ask], headChanges: [] })
  await machine.send(main, ask.id)
  await machine.quiesce()
  assert.equal(liveModel.wires, 1)

  // The vendor idles the session out; the head stays open, the door stands.
  liveModel.pushByte({ kind: "end", cause: "wire", message: "idle" })
  await new Promise((tick) => setTimeout(tick, 50))
  const door = streams.sessionOf(liveHead)
  assert.ok(door !== undefined, "the door outlives the vendor wire")

  // The caller speaks into the standing door: the bytes buffer, the
  // pump redials over the last composed context, and the backlog
  // reaches the FRESH wire — nothing waits for a pass that cannot come.
  const spokenBytes = new Uint8Array([7, 7, 7, 7])
  door.fromClient(spokenBytes)
  await until(() => liveModel.wires === 2)
  await until(() => liveModel.inputBytes.some((held) => held.length === 4 && held[0] === 7))
  assert.equal((await records.snapshot()).head(liveHead)?.status, "open", "the redial is plumbing — no head moved")

  // Later bytes ride the fresh wire directly.
  door.fromClient(new Uint8Array([9]))
  await until(() => liveModel.inputBytes.some((held) => held.length === 1 && held[0] === 9))
  assert.equal(liveModel.wires, 2, "one redial serves — bytes route to whatever wire stands")
})

test("THE DETERMINISTIC DIAL: the run ingress births the live head from the primitives alone — zero model passes on the spawner; the closure still delivers to it", async () => {
  // The witnessed cost (live tape): a button's dial rode a chat pass —
  // ~30 seconds of reasoning before the sandwich. The run door is the
  // same branch machinery sys_run rides, performed at the door with
  // the door's own provenance; the model path stands untouched beside
  // it for an agent that decides to dial itself.
  const { records, machine, streams, liveModel, wordsOf } = await rig(
    [], // the spawner's model is NEVER consulted
    [
      [text("hello — I am on the line"), end],
      [text("goodbye"), call(0, "sys_close", { head: "run-ingress-line" }), end],
    ],
  )
  const born = await machine.ingressRun(main, {
    value: "You are the voice of this line.",
    input: "The user pressed the call button — greet them.",
    name: "run-ingress-line",
    daemon: true,
    config: { model: { provider: "live", model: "scripted-live" } },
  })
  assert.equal(born.head as string, "run-ingress-line")
  await machine.quiesce()

  const bornHead = headNameFrom("run-ingress-line")
  assert.equal(liveModel.wires, 1, "the pass rode the wire — the run door carried the config as a dispatch carry")
  assert.ok((await wordsOf(bornHead)).some((held) => held.role === "assistant" && held.text === "hello — I am on the line"))
  assert.ok(streams.sessionOf(bornHead) !== undefined, "the door followed the modality")
  const mainState = (await records.snapshot()).head(main)!
  assert.equal(mainState.epoch, 0, "the spawner's chain never moved and no pass ran on it")

  // The line ends itself by the ordinary daemon law; the closure
  // delivers to the SPAWNER the run door named.
  liveModel.pushByte({ kind: "transcript", text: "bye" })
  await until(async () => (await records.snapshot()).head(bornHead)?.status === "closed")
  await until(async () => ((await records.snapshot()).head(main)?.inputQueue.length ?? 0) > 0)
})

test("THE RUN DOOR SPEAKS THE ONE VALUE DIALECT: a standing key names the seeded prompt block and the born head's entry IS that block — no instruction text crosses the door", async () => {
  // The paradigm: the boot image seeds the trajectory; an application
  // gesture births a head whose prefix fills from BLOCKS already in
  // the graph. A door carrying prompt prose of its own was a second
  // text lane beside THE VALUE READER — drift, refused here.
  const { records, machine, liveModel } = await rig([], [[text("hello"), end]])
  const at0 = await records.snapshot()
  const state = at0.head(main)!
  const persona = msg({ role: "system", parts: [{ kind: "text", text: "You are the voice on a live line." }] })
  const key = "prompts/persona.md"
  const pair = machineStorePair(state.tip, "seed", { key, value: persona.id as string }, { block: persona.id }, { key, block: persona.id })
  await records.commit({ blocks: [persona, pair.call, pair.result], headChanges: [new Head(state).advance(pair.tip, 0)] })

  const born = await machine.ingressRun(main, {
    value: key,
    input: "greet the caller",
    name: "keyed-line",
    daemon: true,
    config: { model: { provider: "live", model: "scripted-live" } },
  })
  await machine.quiesce()
  const at = await records.snapshot()
  const child = at.head(born.head)!
  const fold = foldStoreView((id) => at.block(id), child.tip)
  const entry = [...fold.values()].find((held) => (held.key as string) === "prefix/entry")
  assert.equal(entry?.block, persona.id, "the standing key LINKED the seeded block — the entry is the block itself, never a re-mint")
  assert.ok(JSON.stringify(liveModel.contexts[0]!.system).includes("You are the voice on a live line"), "the wire opened under the seeded instruction")
})

test("THE SAME ASK DIALS AGAIN: a minted run name climbs past spent names — one button pressed twice births two heads, never head_name_reused", async () => {
  // Witnessed live: the minted name derived from the bare opening ask,
  // so the FIRST dial claimed run/<hash> forever (§6.6) and every
  // later dial of the same words answered head_name_reused — one call
  // per machine lifetime.
  const { machine } = await rig([], [
    [text("hello"), end],
    [text("hello again"), end],
  ])
  const ask = {
    value: "You are the voice of this line.",
    input: "the same opening ask",
    daemon: true,
    config: { model: { provider: "live", model: "scripted-live" } },
  }
  const first = await machine.ingressRun(main, ask)
  const second = await machine.ingressRun(main, ask) // the spawner never moved — same base, same words
  assert.notEqual(first.head, second.head, "each dial is a NEW head")
  await machine.quiesce()
})

test("THE DIAL WALL: a vendor handshake that answers nothing faults the pass instead of hanging it forever — no other wall covers the connect", async () => {
  const { LivePump } = await import("../../machine/live.ts")
  const { StreamRegister } = await import("../../machine/display/stream.ts")
  const { MemoryRecords } = await import("../../adapters/storage/memory-records.ts")
  const { MemoryBlobs } = await import("../../adapters/storage/memory-blobs.ts")
  const records = new MemoryRecords(new MemoryBlobs())
  const streams = new StreamRegister({ mint: () => "wall-token" })
  const model: Model = {
    generate: () => (async function* () {})(),
    live: () => new Promise(() => undefined), // the witnessed class: connect never resolves, never rejects
  }
  const pump = new LivePump({ records, model, streams, send: async () => undefined, dialMs: 50 })
  const t0 = Date.now()
  await assert.rejects(
    pump.ensure(headNameFrom("walled"), { model: { provider: "live", model: "x" } }, { system: [], window: [], brief: "", tools: [], carry: null }),
    (error: unknown) => (error as { fault?: { code?: string } }).fault?.code === "model_timeout",
    "the wall faults — the ladder retries visibly instead of an eternal silent hang",
  )
  assert.ok(Date.now() - t0 < 3000, "the wall is the pump's own bound")
})

test("THE WALL DIES WITH THE RACE: a successful dial outlives its own wall — the timer never shoots a standing session", async () => {
  // Witnessed live: a wall cleared only on abort kept ticking past the
  // SUCCESSFUL dial and closed the session dead exactly dialMs in —
  // every call died mid-greeting to the machine's own timer.
  const { LivePump } = await import("../../machine/live.ts")
  const { StreamRegister } = await import("../../machine/display/stream.ts")
  const { MemoryRecords } = await import("../../adapters/storage/memory-records.ts")
  const { MemoryBlobs } = await import("../../adapters/storage/memory-blobs.ts")
  const records = new MemoryRecords(new MemoryBlobs())
  const streams = new StreamRegister({ mint: () => "outlive-token" })
  let closed = false
  const model: Model = {
    generate: () => (async function* () {})(),
    live: async (_config, _context, signal) => {
      signal.addEventListener("abort", () => {
        closed = true
      })
      return {
        rate: { input: 16000, output: 24000 },
        input: () => undefined,
        events: { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }) },
        turn: () => (async function* () {})(),
        close: () => {
          closed = true
        },
      }
    },
  }
  const pump = new LivePump({ records, model, streams, send: async () => undefined, dialMs: 40 })
  await pump.ensure(headNameFrom("outlived"), { model: { provider: "live", model: "x" } }, { system: [], window: [], brief: "", tools: [], carry: null })
  await new Promise((tick) => setTimeout(tick, 120)) // three walls past the dial
  assert.equal(closed, false, "the wall cleared when the race settled — the session stands")
  pump.stop()
})
