import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import type { Registers } from "../processor/registers.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { Logger } from "../utils/log.ts"
import type { SessionKind } from "../world/session.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import { routineOf, titleOf, type InterruptCause, type ExecutionWorld } from "./execution.ts"

const ROUTINES_VIA = "host:assistant"

/** Application bindings use compiled identities. Names and model classes grant no assistant role. */
export type AssistantRoutines = Readonly<{
  chat: Address
  task?: Address
  voice?: Address
  classifications?: readonly Address[]
  summaries: readonly Address[]
}>
type Options = Readonly<{ logger?: Logger }>
export class InterruptRefused extends Error {}

/** Assistant presentation and Stop controls. Machine owns invocation and return delivery. */
export class AssistantSessions {
  readonly #memory: Memory
  readonly #world: () => ExecutionWorld
  readonly #bindings: RecordedValues
  readonly #roles = new Map<string, SessionKind>()
  readonly logger: Logger | undefined
  #retained = false

  constructor(memory: Memory, world: () => ExecutionWorld, routines: AssistantRoutines, options: Options = {}) {
    this.#memory = memory
    this.#world = world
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
    for (const target of routines.summaries) bind(target, "summary")
    for (const target of routines.classifications ?? []) bind(target, "classification")
    this.logger = options.logger
  }

  get chat(): Address {
    const root = this.#world().sessions()[0]?.sessid
    if (root === undefined) throw new Error("the machine has no root execution yet")
    return root
  }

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
    this.#retained = true
  }

  #runs(identity: Address, role: SessionKind): boolean {
    const routine = routineOf(this.#memory, identity)
    return routine !== undefined && this.#role(routine.target) === role
  }

  #role(target: Address): SessionKind | undefined {
    const own = this.#roles.get(target.toString())
    if (own !== undefined) return own
    const role = this.#bindings.at(this.#world().head).get(target.toString())?.value["role"]
    return role === "chat" || role === "task" || role === "voice" || role === "summary" || role === "classification" ? role : undefined
  }
}
