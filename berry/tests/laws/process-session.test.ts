import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { Bytes } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"
import { processIdFrom } from "../../core/names.ts"
import type { Process, ProcessEvent } from "../../ports/computer.ts"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"
import { ProcessSession } from "../../machine/process-session.ts"
import type { SessionDelivery } from "../../machine/process-session.ts"

const utf8 = new TextEncoder()
const id = processIdFrom(`proc:some-head:sha256:${"a".repeat(64)}`)

class FakeProcess implements Process {
  readonly written: Bytes[] = []
  stdinClosed = false
  stops = 0
  onStop: (() => void) | undefined
  failWrites = false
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
    if (this.failWrites) return Promise.reject(new Error("pipe broke mid-write"))
    this.written.push(bytes)
    return Promise.resolve(bytes.byteLength)
  }

  async closeStdin(): Promise<void> {
    this.stdinClosed = true
  }

  async stop(): Promise<void> {
    this.stops += 1
    this.onStop?.()
  }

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

type Rig = Readonly<{
  process: FakeProcess
  session: ProcessSession
  deliveries: SessionDelivery[]
  driven: Promise<void>
}>

const rig = (options?: Readonly<{ bridge?: LineBridge; holdDeliveries?: (() => Promise<void>)[] }>): Rig => {
  const process = new FakeProcess()
  const deliveries: SessionDelivery[] = []
  const session = new ProcessSession(id, process, options?.bridge, async (delivery) => {
    const hold = options?.holdDeliveries?.shift()
    if (hold !== undefined) await hold()
    deliveries.push(delivery)
  })
  return { process, session, deliveries, driven: session.drive() }
}

test("§11.4 the drain preserves order and delivers exactly one terminal exit", async () => {
  const { process, deliveries, driven } = rig()
  process.emit({ kind: "stdout", bytes: utf8.encode("a") })
  process.emit({ kind: "stderr", bytes: utf8.encode("b") })
  process.emit({ kind: "exit", code: 0, signal: null })
  await driven
  assert.deepEqual(
    deliveries.map((d) => (d.kind === "frame" ? `${d.frame.stream}` : d.kind)),
    ["stdout", "stderr", "exit"],
  )
})

test("§11.4 stream completion without exit is recorded as lost", async () => {
  const { process, deliveries, driven } = rig()
  process.emit({ kind: "stdout", bytes: utf8.encode("half") })
  process.endStream()
  await driven
  assert.deepEqual(deliveries.at(-1), { kind: "lost" })
})

test("§11.6 the bridge tail flushes before the exit delivery", async () => {
  const { process, deliveries, driven } = rig({ bridge: new LineBridge() })
  process.emit({ kind: "stdout", bytes: utf8.encode("tail-no-newline") })
  process.emit({ kind: "exit", code: 0, signal: null })
  await driven
  assert.deepEqual(
    deliveries.map((d) => (d.kind === "frame" ? d.frame.part : d.kind)),
    [{ kind: "text", text: "tail-no-newline" }, "exit"],
  )
})

test("§11.4 stdin writes fault after closure and after the terminal", async () => {
  const { process, session, driven } = rig()
  const signal = new AbortController().signal
  assert.equal(await session.write(utf8.encode("ok"), signal), 2)
  process.onStop = () => process.endStream()
  await session.stop(5)
  await driven
  await assert.rejects(session.write(utf8.encode("late"), signal), (e: unknown) => isFault(e) && e.fault.code === "stdin_closed")
})

test("§11.4 stop closes stdin, waits the grace, then escalates twice at most", async () => {
  const { process, session, driven } = rig()
  process.onStop = () => {
    if (process.stops === 2) process.emit({ kind: "exit", code: null, signal: "SIGKILL" })
  }
  const terminal = await session.stop(10)
  assert.equal(process.stdinClosed, true)
  assert.equal(process.stops, 2)
  assert.equal(terminal, "exit")
  await driven
})

test("§15.8 stop resolves only after the terminal delivery is durable, with its kind", async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { process, session, deliveries, driven } = rig({ holdDeliveries: [() => gate] })
  process.emit({ kind: "exit", code: 0, signal: null })
  const stopping = session.stop(1000)
  const raced = await Promise.race([stopping.then(() => "resolved"), sleepMs(30).then(() => "pending")])
  assert.equal(raced, "pending") // the exit delivery is still held
  release?.()
  assert.equal(await stopping, "exit")
  assert.deepEqual(deliveries.at(-1), { kind: "exit", code: 0, signal: null })
  await driven
})

test("§15.8 a terminal that is not an exit resolves lost", async () => {
  const { process, session, driven } = rig()
  process.onStop = () => process.endStream()
  assert.equal(await session.stop(5), "lost")
  await driven
})

test("§11.6 a lost path flushes the bridge's buffered tail — the partial line lands before the lost record", async () => {
  const { process, deliveries, driven } = rig({ bridge: new LineBridge() })
  process.emit({ kind: "stdout", bytes: utf8.encode("partial-tail") }) // buffered: no newline yet
  process.endStream() // the stream dies without an exit
  await driven
  assert.deepEqual(
    deliveries.map((d) => (d.kind === "frame" ? d.frame.part : d.kind)),
    [{ kind: "text", text: "partial-tail" }, "lost"], // the evidence lands, then the verdict
  )
})
