import { Block as BlockClass, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { LiveWire, Model, ModelConfig, ModelContext } from "../ports/model.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import type { StreamRegister, StreamSession } from "./display/stream.ts"

/**
 * The live pump (docs/LIVE.md) — PURE PLUMBING, never a second
 * stepper: one stepping mechanism exists (the Step), and a streaming
 * model's turn is an ordinary pass riding `wire.turn`. What a pass
 * cannot carry is bytes and the keyboard, and that is ALL this pump
 * owns:
 *
 *  - it caches the standing wire per head (the vendor session is
 *    transport state; the machine holds one per live head);
 *  - it provisions the stream door (the door follows the modality —
 *    the Step asked the model's own zoo) and moves bytes: client
 *    input → wire, wire chunks/cuts → door;
 *  - it lands settled INPUT transcripts as ORDINARY INGRESS — a user
 *    block enqueued and the head woken, exactly a typed message's
 *    road: ASR is the keyboard, literally;
 *  - a dead vendor wire drops from the cache (the door stands; the
 *    next pass reopens over the same composed context);
 *  - a closed head releases everything (the scheduler tells it).
 *
 * No appends beyond ingress, no notes, no closes, no timers, no
 * application words — heads, trajectories, branches and merges stay
 * the one machinery for every model; only the modalities differ.
 */

export type LivePumpParts = Readonly<{
  records: RecordStore
  model: Model
  streams: StreamRegister
  /** Machine.send — ordinary ingress for the keyboard's words. */
  send: (to: HeadName, block: BlockId) => Promise<void>
  /** The dial wall: a vendor handshake that answers nothing within
   * this bound faults the pass instead of hanging it forever — no
   * other wall covers the connect (witnessed live: a silent vendor
   * refusal froze a head's first pass with no verdict at all). */
  dialMs?: number
  log?: Log
}>

/** The dial wall's one home — composition may restate it. */
export const DEFAULT_DIAL_MS = 20_000

type Held = {
  readonly door: StreamSession
  wire: LiveWire | undefined
  controller: AbortController
}

export class LivePump {
  private readonly parts: LivePumpParts
  private readonly held = new Map<HeadName, Held>()
  private readonly log: Log

  constructor(parts: LivePumpParts) {
    this.parts = parts
    this.log = parts.log ?? SILENT
  }

  /** The Step's one ask before a live pass: the standing wire, opened
   * on first use — the door provisioned with it, the byte plane bound. */
  async ensure(head: HeadName, config: ModelConfig, context: ModelContext): Promise<LiveWire> {
    let held = this.held.get(head)
    if (held === undefined) {
      const { session } = this.parts.streams.provision(head, head as string)
      held = { door: session, wire: undefined, controller: new AbortController() }
      this.held.set(head, held)
    }
    if (held.wire !== undefined) return held.wire
    held.controller = new AbortController()
    const controller = held.controller
    const wire = await Promise.race([
      this.parts.model.live!(config, context, controller.signal),
      new Promise<never>((_, reject) => {
        const wall = setTimeout(() => {
          controller.abort() // the abandoned connect must not leak a session
          reject(fault("model_timeout", { head: head as string, detail: `the live wire answered nothing within ${this.parts.dialMs ?? DEFAULT_DIAL_MS}ms` }))
        }, this.parts.dialMs ?? DEFAULT_DIAL_MS)
        wall.unref?.()
        controller.signal.addEventListener("abort", () => clearTimeout(wall), { once: true })
      }),
    ])
    held.wire = wire
    held.door.bind({
      attached: () => undefined, // the session stands either way; a client just starts hearing
      input: (bytes) => wire.input(bytes),
      departed: () => undefined, // departure is a fact, never an ending
    })
    held.door.ready({ rate: { input: wire.rate.input, output: wire.rate.output } })
    void this.pump(head, held, wire).catch((error) => this.log.error("live pump failed", { head, error: String(error) }))
    this.log.info("live wire open", { head })
    return wire
  }

  private async pump(head: HeadName, held: Held, wire: LiveWire): Promise<void> {
    for await (const event of wire.events) {
      if (event.kind === "chunk") {
        held.door.chunk(event.item, event.bytes)
        continue
      }
      if (event.kind === "cut") {
        held.door.control("cut", { item: event.item })
        continue
      }
      if (event.kind === "transcript") {
        // THE KEYBOARD: the settled words land as ordinary ingress —
        // the same road a typed message takes, block then enqueue.
        const block = BlockClass.create({
          type: MESSAGE_TYPE,
          payload: { role: "user", parts: [{ kind: "text", text: event.text }] },
          provenance: machineProvenance("transcript"),
          parents: [],
        })
        await this.parts.records.commit({ blocks: [block], headChanges: [] })
        await this.parts.send(head, block.id)
        continue
      }
      if (event.kind === "fault") {
        this.log.warn("live wire fault", { head, message: event.message })
        continue
      }
      // end: the vendor wire died or was closed — the wire leaves the
      // cache, the door stands, the next pass reopens.
      break
    }
    if (this.held.get(head) === held) held.wire = undefined
    this.log.info("live wire ended", { head })
  }

  /** The head closed through the ordinary roads — the scheduler says
   * so; the pump severs its plumbing. Idempotent. */
  release(head: HeadName): void {
    const held = this.held.get(head)
    if (held === undefined) return
    held.wire?.close()
    held.controller.abort()
    this.parts.streams.close(head)
    this.held.delete(head)
    this.log.info("live released", { head })
  }

  /** Shutdown: sever every wire; heads stay open and the next boot's
   * pass reopens from the record alone. */
  stop(): void {
    for (const head of [...this.held.keys()]) this.release(head)
  }
}
