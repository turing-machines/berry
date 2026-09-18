import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { isJsonObject } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { World } from "../world/world.ts"
import type { FloorAnswer, FloorAsk, FloorHold, FloorPort, HeldDelivery } from "../world/floor.ts"
import { callHistory } from "./call-history.ts"
import { returnedText, SESSIONS_VIA } from "./sessions.ts"
export type { FloorAnswer, FloorAsk, FloorHold, FloorPort, HeldDelivery } from "../world/floor.ts"

type FloorWorld = Pick<World, "sessions" | "launch" | "subscribe" | "acceptTo">
type Options = Readonly<{ timeoutMs?: number; tickMs?: number; holdMs?: number; threshold?: number; now?: () => number }>
type Held = { delivery: HeldDelivery; since: number; lastWordAt: number; head: string | undefined; attempts: number; busy: boolean; again: boolean; timer: ReturnType<typeof setTimeout> | undefined; unsubscribe: () => void }

/** The floor owner: the seed's floor program, a program of the decision class the composition withholds from the
 * model, asked by the machine whether words it holds for a call, a task's ending, should be spoken now or wait for a
 * pause in the people's own talk. The chat line has the words already; the call hears them when the floor is free:
 * the decision is asked at once, again whenever a word lands on the call's line, and again as the silence grows, and
 * the words go over the people only when the decision says they cannot wait or the hold has run its bound. A decision
 * that fails gives the floor, never the silence: the person asked for the words. */
export class Floor implements FloorPort, FloorHold {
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

  /** Whether this machine decides at all: the seed offers the program and the catalog binds a decision row to it. */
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
    this.#logger?.info("floor.held", { id: delivery.id, kind: delivery.kind, characters: delivery.words.length })
    void this.#consider(held)
    return true
  }

  async decide(ask: FloorAsk, signal?: AbortSignal): Promise<FloorAnswer | undefined> {
    if (this.#target === undefined) return undefined
    const world = this.#world()
    try {
      const sessid = await world.launch(this.#target, appendValue(this.#memory, { id: ask.id, words: ask.words, kind: ask.kind, transcript: ask.transcript, silence_ms: ask.silenceMs }))
      await this.#ended(sessid, signal)
      const answer = this.#answer(sessid)
      this.#logger?.info("floor.decided", { id: ask.id, silenceMs: ask.silenceMs, ...(answer ?? { failed: true }) })
      return answer
    } catch (error) {
      this.#logger?.warn("floor.failed", { id: ask.id, error: errorMessage(error) })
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
          this.#logger?.info("floor.dropped", { id: held.delivery.id, reason: "the call ended" })
          this.#release(held)
          return
        }
        clearTimeout(held.timer)
        held.timer = undefined
        const now = this.#now()
        const silenceMs = Math.max(0, now - held.lastWordAt)
        held.attempts += 1
        const lines = callHistory(this.#memory, head, () => false).messages.slice(-12).map(line => ({ role: line.role, text: line.text }))
        const answer = await this.decide({ id: `${held.delivery.id}#${held.attempts}`, words: held.delivery.words, kind: held.delivery.kind, transcript: lines, silenceMs })
        if (this.#closed || !this.#held.has(held.delivery.id)) return
        const heldMs = this.#now() - held.since
        const reason = answer === undefined ? "the decision failed" : answer.speak >= this.#threshold ? "the floor is free" : answer.urgency >= 2.5 ? "the words cannot wait" : heldMs >= this.#holdMs ? "the hold ran its bound" : undefined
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
      this.#logger?.info("floor.spoken", { id: held.delivery.id, reason, heldMs, attempts: held.attempts })
    } catch (error) {
      this.#logger?.warn("floor.lost", { id: held.delivery.id, reason, error: errorMessage(error) })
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

  #ended(sessid: Address, signal?: AbortSignal): Promise<void> {
    const world = this.#world()
    const terminal = (): boolean => world.sessions().some(session => session.sessid.equals(sessid) && session.status === "terminal")
    if (terminal()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = (): void => { clearTimeout(timer); unsubscribe(); signal?.removeEventListener("abort", abort) }
      const abort = (): void => { done(); reject(new Error("the ask was withdrawn before the decision")) }
      const timer = setTimeout(() => { done(); reject(new Error(`the decision did not end within ${this.#timeoutMs} ms`)) }, this.#timeoutMs)
      const unsubscribe = world.subscribe(() => { if (terminal()) { done(); resolve() } })
      signal?.addEventListener("abort", abort, { once: true })
      if (terminal()) { done(); resolve() }
    })
  }

  /** The answers as the session returned them: the frame's words spelling the answers, read as the contract's data. */
  #answer(sessid: Address): FloorAnswer | undefined {
    const session = this.#world().sessions().find(held => held.sessid.equals(sessid))
    if (session === undefined) return undefined
    const text = returnedText(this.#memory, session.head)
    if (text === undefined) return undefined
    let answers: unknown
    try { answers = parseJson(text, { repair: false }) } catch { return undefined }
    if (!isJsonObject(answers)) return undefined
    const speak = answers["speak"], urgency = answers["urgency"]
    if (!isJsonObject(speak) || typeof speak["noul"] !== "number" || !isJsonObject(urgency) || typeof urgency["score"] !== "number") return undefined
    return { speak: speak["noul"], urgency: urgency["score"] }
  }
}

/** Whether a computation is a call: its origin runs the program the owners name as the call's. */
export const isCall = (memory: Pick<Memory, "get">, identity: Address, call: (target: Address) => boolean): boolean => {
  try {
    const origin = readEvent(memory, identity)
    return origin.kind === "origin" && call(origin.target)
  } catch { return false }
}

