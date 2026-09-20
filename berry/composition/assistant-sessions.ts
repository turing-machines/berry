import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import { contextDescriptorAt, routineClass } from "../processor/context-descriptor.ts"
import type { InputOptions } from "../processor/record.ts"
import type { InputContent } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import type { Registers } from "../processor/registers.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { Logger } from "../utils/log.ts"
import type { SpeakingHold } from "../world/speaking.ts"
import type { SessionKind } from "../world/session.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import type { SessionEnding } from "./media-sessions.ts"
import { clipTranscript, lineTranscript } from "./transcript.ts"
import { IndependentExecution, argumentOf, routineOf, titleOf, type InterruptCause, type ExecutionWorld } from "./execution.ts"
import { deliverTask, deliverSummary, SESSIONS_VIA, type DeliveryContext } from "./assistant-delivery.ts"

const ROUTINES_VIA = "host:assistant"
const BINDINGS_VERSION = "routine-bindings:1"

/** Application bindings use compiled identities. Names and model classes grant no assistant role. */
export type AssistantRoutines = Readonly<{
  chat: Address
  task?: Address
  voice?: Address
  classifications?: readonly Address[]
  summaries: Readonly<{ voice?: Address; recording?: Address }>
}>
type Options = Readonly<{ speaking?: SpeakingHold; logger?: Logger; now?: () => string }>
export class InterruptRefused extends Error {}

/** The assistant's feed, call summaries and Stop controls. This is application policy over ordinary executions,
 * not a registry of runtime types. The graph owns completion and delivery receipts. */
export class AssistantSessions implements DeliveryContext {
  readonly #memory: Memory
  readonly #world: () => ExecutionWorld
  readonly #routines: AssistantRoutines
  readonly #records: RecordedValues
  readonly #bindings: RecordedValues
  readonly #roles = new Map<string, SessionKind>()
  readonly speaking: SpeakingHold | undefined
  readonly logger: Logger | undefined
  readonly #now: () => string
  #delivering: Promise<void> = Promise.resolve()
  #unsubscribe: (() => void) | undefined
  #epoch = 0
  #scheduled = false
  #retained = false

  constructor(memory: Memory, world: () => ExecutionWorld, routines: AssistantRoutines, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#routines = routines
    this.#records = new RecordedValues(memory, SESSIONS_VIA)
    this.#bindings = new RecordedValues(memory, ROUTINES_VIA)
    const bind = (target: Address | undefined, role: SessionKind): void => {
      if (target === undefined) return
      const key = target.toString(), previous = this.#roles.get(key)
      if (previous !== undefined && previous !== role) throw new Error("one routine cannot have conflicting assistant roles")
      this.#roles.set(key, role)
    }
    bind(routines.chat, "chat")
    bind(routines.task, "task")
    bind(routines.voice, "voice")
    for (const target of Object.values(routines.summaries)) bind(target, "summary")
    for (const target of routines.classifications ?? []) bind(target, "classification")
    this.speaking = options.speaking
    this.logger = options.logger
    this.#now = options.now ?? (() => new Date().toISOString())
  }

  get chat(): Address {
    const root = this.#world().sessions()[0]?.sessid
    if (root === undefined) throw new Error("the machine has no root execution yet")
    return root
  }

  now(): string { return this.#now() }

  /** Presentation only. IndependentExecution semantics never dispatch on this label. */
  kindOfRoutine(target: Address): SessionKind {
    return this.#role(target) ?? "task"
  }

  kindOf(identity: Address): SessionKind | undefined {
    if (identity.equals(this.chat)) return "chat"
    const routine = routineOf(this.#memory, identity)
    return routine === undefined ? undefined : this.kindOfRoutine(routine.target)
  }

  tag(sessid: Address): Readonly<{ session: string; kind?: SessionKind; title?: string }> {
    const routine = routineOf(this.#memory, sessid)
    return routine === undefined ? { session: sessid.toString() } : { session: sessid.toString(), kind: this.kindOf(sessid)!, title: titleOf(this.#memory, sessid) ?? routine.name }
  }

  hidden(target: Address): boolean {
    const role = this.#role(target)
    return role === "summary" || role === "classification"
  }

  isCall(identity: Address): boolean { return this.#runs(identity, "voice") }
  isCallRoutine(target: Address): boolean { return this.#role(target) === "voice" }
  isTask(identity: Address): boolean { return !identity.equals(this.chat) && this.#runs(identity, "task") }

  held(registers: Pick<Registers, "sessid" | "frame">): boolean {
    return registers.frame === undefined && this.isCall(registers.sessid)
  }

  async interrupt(sessid: Address | undefined, cause?: InterruptCause): Promise<boolean> {
    const identity = sessid ?? this.chat
    const by = cause?.by ?? "person"
    try {
      const routine = routineOf(this.#memory, identity)
      if (routine === undefined || this.hidden(routine.target) || !this.#world().sessions().some(session => session.sessid.equals(identity))) {
        throw new InterruptRefused("no session a person or a line can interrupt stands at that address")
      }
      if (this.isCall(identity)) throw new InterruptRefused("a call ends when the person hangs up and is never interrupted")
      const root = identity.equals(this.chat)
      if (!root && !this.open(identity)) throw new InterruptRefused("the execution has ended already")
      const interrupted = await this.#world().interrupt(root ? undefined : identity, cause)
      this.logger?.info("session.interrupted", { ...this.tag(identity), by, ...(cause?.reason === undefined ? {} : { reason: cause.reason.slice(0, 200) }), interrupted })
      return interrupted
    } catch (error) {
      this.logger?.info("session.interrupt.refused", { ...this.tag(identity), by, reason: errorMessage(error).slice(0, 200) })
      throw error
    }
  }

  open(identity: Address): boolean {
    return this.#world().sessions().some(session => session.sessid.equals(identity) && session.status !== "terminal")
  }

  published(id: string): boolean { return this.#records.at(this.#world().head).has(id) }

  async publish(id: string, value: Address, effect?: Readonly<{ to: Address; content: InputContent; options: InputOptions }>, wake?: true): Promise<boolean> {
    return await this.#world().publish(SESSIONS_VIA, head => this.#records.at(head).has(id) ? undefined : { value, ...(effect === undefined ? {} : { effect: { kind: "input" as const, ...effect } }), ...(wake === true ? { wake } : {}) }) !== undefined
  }

  summarized(source: Address): boolean {
    if (this.published(`summary:${source}`)) return true
    const spelled = reference(source)
    return this.#world().sessions().some(session => {
      const routine = routineOf(this.#memory, session.sessid)
      return routine !== undefined && this.#isSummary(routine.target) && argumentOf(this.#memory, session.sessid)["source"] === spelled
    })
  }

  async summarize(kind: "voice" | "recording", ending: SessionEnding): Promise<void> {
    if (ending.transcript.length === 0 || this.summarized(ending.source)) return
    const target = this.#routines.summaries[kind]
    if (target === undefined) { this.logger?.warn("summary.unavailable", { kind, source: ending.source.toString() }); return }
    const source = ending.source.toString()
    try {
      const clipped = clipTranscript(ending.transcript)
      const argument = appendValue(this.#memory, { ...(ending.named ?? {}), source: reference(ending.source), link: ending.link,
        ...(ending.began === undefined ? {} : { began: ending.began }), transcript: [...clipped.transcript], ...(clipped.unread === undefined ? {} : { unread: clipped.unread }) })
      const id = `summary:${source}`
      const value = appendValue(this.#memory, { id, kind: "summary-launch", source: reference(ending.source), routine: reference(target) })
      // Receipt and launch share one commit, including when an old owner is retiring as its replacement starts.
      // A failed admission commits neither, so a later request can retry without any process-local latch.
      const published = await this.#world().publish(SESSIONS_VIA, head => this.#records.at(head).has(id) || this.summarized(ending.source) ? undefined : { value, effect: { kind: "launch", target, argument } })
      if (published === undefined) return
      const session = this.#world().sessions().find(session => routineOf(this.#memory, session.sessid)?.target.equals(target) === true && argumentOf(this.#memory, session.sessid)["source"] === reference(ending.source))
      this.logger?.info("summary.launched", { kind, source, lines: ending.transcript.length, ...(session === undefined ? {} : { session: session.sessid.toString() }) })
    } catch (error) { this.logger?.warn("summary.launch", { kind, source, error: errorMessage(error) }) }
  }

  start(): void {
    this.stop()
    this.#unsubscribe = this.#world().subscribe(() => this.#schedule())
    this.#schedule()
  }

  /** Pin application bindings in the same graph as their executions. Updating source must not reinterpret an
   * old task, expose an old private result or lose an old call's summary after restart. */
  async retain(): Promise<void> {
    if (this.#retained) return
    for (const [id, role] of this.#roles) {
      const value = appendValue(this.#memory, { id, role, routine: `sha256:${id}` })
      await this.#world().publish(ROUTINES_VIA, head => {
        const prior = this.#bindings.at(head).get(id)
        if (prior !== undefined && prior.value["role"] !== role) throw new Error("a standing routine has a different assistant role")
        return prior === undefined ? { value } : undefined
      })
    }
    const version = appendValue(this.#memory, { id: BINDINGS_VERSION })
    await this.#world().publish(ROUTINES_VIA, head => this.#bindings.at(head).has(BINDINGS_VERSION) ? undefined : { value: version })
    this.#retained = true
  }

  /** One-time upgrade of already standing histories written by the removed name-based registry. Its old
   * interpretation is frozen as addresses before the new runtime admits work. No future launch uses these rules.
   * The version receipt is written last by retain(), so interrupted upgrades can finish on the next boot. */
  async upgradeBindings(): Promise<void> {
    if (!this.#bindings.at(this.#world().head).has(BINDINGS_VERSION)) {
      for (const session of this.#world().sessions()) {
        const routine = routineOf(this.#memory, session.sessid)
        if (routine === undefined || this.#roles.has(routine.target.toString())) continue
        const descriptor = contextDescriptorAt(this.#memory, routine.target)!
        const role = routineClass(descriptor) === "classifier" ? "classification"
          : descriptor.name === "chat" ? "chat" : descriptor.name === "voice" ? "voice"
          : descriptor.name === "recording-summary" || descriptor.name === "voice-summary" ? "summary" : "task"
        this.#roles.set(routine.target.toString(), role)
      }
    }
    await this.retain()
  }

  stop(): void {
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#epoch++
    this.#scheduled = false
  }

  #schedule(): void {
    if (this.#scheduled) return
    this.#scheduled = true
    const epoch = this.#epoch
    this.#delivering = this.#delivering.then(async () => {
      if (epoch !== this.#epoch) return
      this.#scheduled = false
      await this.#deliver(epoch)
    }).catch(error => { this.logger?.warn("sessions.deliver", { error: errorMessage(error) }) })
  }

  /** Explicit drain and subscription share one queue: concurrent observers cannot launch duplicate summaries. */
  deliver(): Promise<void> {
    const epoch = this.#epoch
    const next = this.#delivering.then(() => this.#deliver(epoch))
    this.#delivering = next.catch(error => { this.logger?.warn("sessions.deliver", { error: errorMessage(error) }) })
    return next
  }

  async #deliver(epoch: number): Promise<void> {
    if (epoch !== this.#epoch || this.#world().sessions()[0] === undefined) return
    if (!this.#retained) await this.retain()
    for (const held of this.#world().sessions().slice(1)) {
      if (epoch !== this.#epoch) return
      if (held.status !== "terminal") continue
      const routine = routineOf(this.#memory, held.sessid)
      if (routine === undefined) continue
      const execution = new IndependentExecution(this.#memory, this.#world, held.sessid)
      if (this.#role(routine.target) === "task") await deliverTask(this.#memory, this.#world(), execution, this)
      else if (this.#isSummary(routine.target)) await deliverSummary(this.#memory, execution, this)
      else if (this.isCall(held.sessid) && !this.summarized(held.sessid)) {
        const transcript = lineTranscript(this.#memory, held.head)
        await this.summarize("voice", { source: held.sessid, link: `session:${reference(held.sessid)}`, transcript, named: { session: reference(held.sessid) } })
      }
    }
  }

  #runs(identity: Address, role: SessionKind): boolean {
    const routine = routineOf(this.#memory, identity)
    return routine !== undefined && this.#role(routine.target) === role
  }

  #isSummary(target: Address): boolean { return this.#role(target) === "summary" }

  #role(target: Address): SessionKind | undefined {
    const own = this.#roles.get(target.toString())
    if (own !== undefined) return own
    const role = this.#bindings.at(this.#world().head).get(target.toString())?.value["role"]
    return role === "chat" || role === "task" || role === "voice" || role === "summary" || role === "classification" ? role : undefined
  }
}
