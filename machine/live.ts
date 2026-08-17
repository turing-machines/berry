import { fault } from "../core/fault.ts"
import type { HeadName } from "../core/names.ts"
import type { LiveWire, Model, ModelConfig, ModelContext } from "../ports/model.ts"
import { NO_CARRIER } from "../ports/model.ts"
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
 *  - a dead vendor wire drops from the cache; THE WIRE FOLLOWS THE
 *    BYTES: input arriving with no wire standing buffers briefly and
 *    redials over the last composed context, so a vendor that idles
 *    out a quiet session never strands a speaking client (witnessed
 *    live: a closure once pinned the dead wire and every later byte
 *    poured into it while no pass could ever come to reopen);
 *  - a closed head releases everything (the scheduler tells it).
 *
 * No appends beyond ingress, no notes, no closes, no timers, no
 * application words — heads, trajectories, branches and merges stay
 * the one machinery for every model; only the modalities differ.
 */

export type LivePumpParts = Readonly<{
  /** The live dial itself, never a maybe: the port marks `live`
   * optional, but a pump over a dial-less surface was a raw TypeError
   * waiting on a card that lied — the type carries the proof and the
   * `!` is deleted; composition narrows once at boot. */
  live: NonNullable<Model["live"]>
  streams: StreamRegister
  /** Machine.ingressTranscript — the keyboard's one landing road. */
  transcript: (to: HeadName, text: string) => Promise<void>
  /** The dial wall: a vendor handshake that answers nothing within
   * this bound faults the pass instead of hanging it forever — no
   * other wall covers the connect (witnessed live: a silent vendor
   * refusal froze a head's first pass with no verdict at all). */
  dialMs?: number
  log?: Log
}>

/** The dial wall's one home — composition may restate it. */
export const DEFAULT_DIAL_MS = 20_000

/** The input backlog's bound while a wire reopens — about ten seconds
 * of PCM16 at the dialects' input rates; beyond it the OLDEST bytes
 * drop (fresh speech outranks a stale head start). */
const BACKLOG_LIMIT_BYTES = 320_000

type Held = {
  readonly door: StreamSession
  wire: LiveWire | undefined
  opening: Promise<LiveWire> | undefined
  controller: AbortController
  /** The last composed pass's selection — what a byte-triggered
   * redial reopens over; the next pass re-ensures with fresh
   * composition either way. */
  config: ModelConfig | undefined
  context: ModelContext | undefined
  backlog: Uint8Array[]
  backlogBytes: number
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
   * on first use — the door provisioned with it, the byte plane bound
   * ONCE to the head (never to a wire instance: a dead wire must not
   * keep swallowing the client's bytes through a stale closure). */
  async ensure(head: HeadName, config: ModelConfig, context: ModelContext): Promise<LiveWire> {
    let held = this.held.get(head)
    if (held === undefined) {
      const { session } = this.parts.streams.provision(head, head as string)
      held = { door: session, wire: undefined, opening: undefined, controller: new AbortController(), config: undefined, context: undefined, backlog: [], backlogBytes: 0 }
      this.held.set(head, held)
      held.door.bind({
        attached: () => undefined, // the session stands either way; a client just starts hearing
        input: (bytes) => this.pour(head, bytes),
        departed: () => undefined, // departure is a fact, never an ending
      })
    }
    held.config = config
    held.context = context
    return held.wire ?? this.open(head, held)
  }

  /** Client bytes route to WHATEVER wire stands now; with none, they
   * buffer under a bound and the pump redials — the wire follows the
   * bytes, so a quiet line's vendor timeout heals on the next word. */
  private pour(head: HeadName, bytes: Uint8Array): void {
    const held = this.held.get(head)
    if (held === undefined) return
    if (held.wire !== undefined) {
      held.wire.input(bytes)
      return
    }
    held.backlog.push(bytes)
    held.backlogBytes += bytes.byteLength
    while (held.backlogBytes > BACKLOG_LIMIT_BYTES && held.backlog.length > 1) {
      const dropped = held.backlog.shift()!
      held.backlogBytes -= dropped.byteLength
    }
    if (held.config !== undefined && held.context !== undefined) {
      void this.open(head, held).catch((error) => this.log.warn("live redial failed", { head, error: String(error) }))
    }
  }

  /** One opener for both roads (the pass's ensure, the byte-plane
   * redial) — concurrent asks share the in-flight dial. */
  private open(head: HeadName, held: Held): Promise<LiveWire> {
    if (held.wire !== undefined) return Promise.resolve(held.wire)
    if (held.opening !== undefined) return held.opening
    const config = held.config
    const context = held.context
    // §10.13: the pump's own walls speak the CARRIER'S class — a
    // delivery that never happened is no_carrier and the machine
    // re-runs the pass; model_timeout minted here once skipped the
    // redo rung and landed as teaching input.
    if (config === undefined || context === undefined) {
      return Promise.reject(fault(NO_CARRIER, { head: head as string, detail: "no composed context to open the live wire over" }))
    }
    held.controller = new AbortController()
    const controller = held.controller
    // The wall dies WITH the race — win or lose (witnessed live: a
    // wall cleared only on abort kept ticking past a SUCCESSFUL dial
    // and shot the standing session dead exactly 20 seconds in; every
    // call died mid-greeting to the machine's own timer).
    let wall: ReturnType<typeof setTimeout> | undefined
    held.opening = Promise.race([
      this.parts.live(config, context, controller.signal),
      new Promise<never>((_, reject) => {
        wall = setTimeout(() => {
          controller.abort() // the abandoned connect must not leak a session
          reject(fault(NO_CARRIER, { head: head as string, detail: `the live wire answered nothing within ${this.parts.dialMs ?? DEFAULT_DIAL_MS}ms` }))
        }, this.parts.dialMs ?? DEFAULT_DIAL_MS)
        wall.unref?.()
      }),
    ])
      .then((wire) => {
        if (this.held.get(head) !== held) {
          wire.close() // released while dialing — nothing may keep the session
          return wire
        }
        held.wire = wire
        held.door.ready({ rate: { input: wire.rate.input, output: wire.rate.output } })
        for (const bytes of held.backlog.splice(0)) wire.input(bytes)
        held.backlogBytes = 0
        void this.pump(head, held, wire).catch((error) => this.log.error("live pump failed", { head, error: String(error) }))
        this.log.info("live wire open", { head })
        return wire
      })
      .finally(() => {
        if (wall !== undefined) clearTimeout(wall)
        held.opening = undefined
      })
    return held.opening
  }

  private async pump(head: HeadName, held: Held, wire: LiveWire): Promise<void> {
    let cause = "ended"
    let message: string | undefined
    try {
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
          // THE KEYBOARD: the settled words enter through Machine's one
          // transcript ingress. The pump owns no commit path — a direct
          // append here once made ASR a privileged second door beside
          // typed input and skipped the composition redactor. A refused
          // landing (the head closing under a hang-up race) loses one
          // witness, never the byte plane: the pump pumps on.
          try {
            await this.parts.transcript(head, event.text)
          } catch (error) {
            this.log.warn("transcript refused", { head, error: String(error) })
          }
          continue
        }
        if (event.kind === "fault") {
          this.log.warn("live wire fault", { head, message: event.message })
          continue
        }
        // end: the vendor wire died or was closed — the wire leaves the
        // cache; the door stands, and the next pass or the next input
        // byte reopens.
        cause = event.cause
        message = event.message
        break
      }
    } finally {
      // ONE exit for every road out — a throw once skipped this line
      // and the dead wire stayed cached: the client kept pouring bytes
      // into it while nothing read the vendor side, a silently mute line.
      if (this.held.get(head) === held && held.wire === wire) held.wire = undefined
      this.log.info("live wire ended", { head, cause, ...(message === undefined ? {} : { message }) })
    }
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
