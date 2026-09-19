import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { reference } from "../processor/references.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { SpeakingAnswer, SpeakingAsk, SpeakingHold, SpeakingPort, HeldDelivery } from "../world/speaking.ts"
import { voiceCallHistory } from "./voice-call-history.ts"
import { ClassificationSession, noul, score } from "./sessions/classification-session.ts"
import type { SessionWorld } from "./sessions/session.ts"
import { SESSIONS_VIA } from "./sessions/via.ts"
export type { SpeakingAnswer, SpeakingAsk, SpeakingHold, SpeakingPort, HeldDelivery } from "../world/speaking.ts"

/** The speaking classification: whether words the machine holds for a call are spoken now, and how long they can wait. */
export class SpeakingClassification extends ClassificationSession<SpeakingAnswer> {
  parse(answers: Record<string, Json>): SpeakingAnswer | undefined {
    const now = noul(answers, "now"), urgency = score(answers, "urgency")
    return now === undefined || urgency === undefined ? undefined : { now, urgency }
  }
  async onEnded(): Promise<void> { /* The speaking that asked reads the answer. */ }
}

type FloorWorld = SessionWorld
type Options = Readonly<{ timeoutMs?: number; tickMs?: number; holdMs?: number; threshold?: number; now?: () => number }>
type Held = { delivery: HeldDelivery; since: number; lastWordAt: number; head: string | undefined; attempts: number; busy: boolean; again: boolean; timer: ReturnType<typeof setTimeout> | undefined; unsubscribe: () => void }

/** The speaking owner: the seed's speaking program, a program of the classifier class the composition withholds from the
 * model, asked by the machine whether words it holds for a call, a task's ending, should be spoken now or wait for a
 * pause in the people's own talk. The chat line has the words already; the call hears them when the speaking classifier says the people paused:
 * the decision is asked at once, again whenever a word lands on the call's line, and again as the silence grows, and
 * the words go over the people only when the decision says they cannot wait or the hold has run its bound. A decision
 * that fails speaks the words, never holds them in silence: the person asked for the words. */
export class Speaking implements SpeakingPort, SpeakingHold {
  readonly #memory: Memory
  readonly #world: () => FloorWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #tickMs: number
  readonly #holdMs: number
  readonly #threshold: number
  readonly #now: () => number
  readonly #held = new Map<string, Held>()
  #closed = false

  constructor(memory: Memory, world: () => FloorWorld, target: Address | undefined, logger?: Logger, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = options.timeoutMs ?? 8000
    this.#tickMs = options.tickMs ?? 4000
    this.#holdMs = options.holdMs ?? 90_000
    this.#threshold = options.threshold ?? 0.5
    this.#now = options.now ?? (() => Date.now())
  }

  /** Whether this machine classifies at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined && !this.#closed }
  /** The deliveries held now, by id. */
  get holding(): readonly string[] { return [...this.#held.keys()] }

  hold(delivery: HeldDelivery): boolean {
    if (!this.offered || this.#held.has(delivery.id)) return false
    const now = this.#now()
    const held: Held = { delivery, since: now, lastWordAt: now, head: this.#headOf(delivery.to), attempts: 0, busy: false, again: false, timer: undefined, unsubscribe: () => undefined }
    // A word on the call's line, the people's or Berry's, moves the silence and asks again.
    held.unsubscribe = this.#world().subscribe(() => {
      const head = this.#headOf(delivery.to)
      if (head === held.head) return
      held.head = head
      held.lastWordAt = this.#now()
      void this.#consider(held)
    })
    this.#held.set(delivery.id, held)
    this.#logger?.info("speaking.held", { id: delivery.id, kind: delivery.kind, characters: delivery.words.length })
    void this.#consider(held)
    return true
  }

  async classify(ask: SpeakingAsk, signal?: AbortSignal): Promise<SpeakingAnswer | undefined> {
    if (this.#target === undefined) return undefined
    try {
      const make = (sessid: Address): SpeakingClassification => new SpeakingClassification(this.#memory, this.#world, sessid, "speaking")
      const { answers: answer } = await ClassificationSession.classify(make, this.#world(), this.#memory, this.#target, { id: ask.id, words: ask.words, kind: ask.kind, transcript: [...ask.transcript], silence_ms: ask.silenceMs }, this.#timeoutMs, signal)
      this.#logger?.info("speaking.classified", { id: ask.id, silenceMs: ask.silenceMs, ...(answer ?? { failed: true }) })
      return answer
    } catch (error) {
      this.#logger?.warn("speaking.failed", { id: ask.id, error: errorMessage(error) })
      return undefined
    }
  }

  close(): void {
    this.#closed = true
    for (const held of this.#held.values()) this.#release(held)
  }

  async #consider(held: Held): Promise<void> {
    if (held.busy) { held.again = true; return }
    held.busy = true
    try {
      for (;;) {
        held.again = false
        if (this.#closed || !this.#held.has(held.delivery.id)) return
        const head = this.#openHead(held.delivery.to)
        if (head === undefined) {
          // The call is over: the chat has the words, as a task outlives a call.
          this.#logger?.info("speaking.dropped", { id: held.delivery.id, reason: "the call ended" })
          this.#release(held)
          return
        }
        clearTimeout(held.timer)
        held.timer = undefined
        const now = this.#now()
        const silenceMs = Math.max(0, now - held.lastWordAt)
        held.attempts += 1
        const lines = voiceCallHistory(this.#memory, head, () => false).messages.slice(-12).map(line => ({ role: line.role, text: line.text }))
        const answer = await this.classify({ id: `${held.delivery.id}#${held.attempts}`, words: held.delivery.words, kind: held.delivery.kind, transcript: lines, silenceMs })
        if (this.#closed || !this.#held.has(held.delivery.id)) return
        const heldMs = this.#now() - held.since
        const reason = answer === undefined ? "the decision failed" : answer.now >= this.#threshold ? "the people paused" : answer.urgency >= 2.5 ? "the words cannot wait" : heldMs >= this.#holdMs ? "the hold ran its bound" : undefined
        if (reason !== undefined) {
          await this.#speak(held, reason, heldMs)
          return
        }
        if (!held.again) {
          // Nothing landed while deciding: ask again when the silence has grown, unless a word comes first.
          held.timer = setTimeout(() => { void this.#consider(held) }, this.#tickMs)
          held.timer.unref?.()
          return
        }
      }
    } finally { held.busy = false }
  }

  async #speak(held: Held, reason: string, heldMs: number): Promise<void> {
    this.#release(held)
    try {
      await this.#world().acceptTo(held.delivery.to, [{ kind: "data", address: held.delivery.value, mediaType: "application/json" }], { source: "machine", origin: { via: SESSIONS_VIA, from: reference(held.delivery.from) } })
      this.#logger?.info("speaking.spoken", { id: held.delivery.id, reason, heldMs, attempts: held.attempts })
    } catch (error) {
      this.#logger?.warn("speaking.lost", { id: held.delivery.id, reason, error: errorMessage(error) })
    }
  }

  #release(held: Held): void {
    clearTimeout(held.timer)
    held.timer = undefined
    held.unsubscribe()
    this.#held.delete(held.delivery.id)
  }

  #headOf(identity: Address): string | undefined {
    try { return this.#world().sessions().find(session => session.sessid.equals(identity))?.head.toString() } catch { return undefined }
  }

  /** The call's head while the call stands open; nothing once it ended. */
  #openHead(identity: Address): Address | undefined {
    const session = this.#world().sessions().find(session => session.sessid.equals(identity))
    return session === undefined || session.status === "terminal" ? undefined : session.head
  }
}
