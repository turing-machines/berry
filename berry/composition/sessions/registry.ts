import type { Address } from "../../memory/address.ts"
import type { Memory } from "../../memory/memory.ts"
import { contextDescriptorAt, programClass } from "../../processor/context-descriptor.ts"
import type { InputOptions } from "../../processor/record.ts"
import type { InputContent } from "../../processor/processor.ts"
import { reference } from "../../processor/references.ts"
import type { Registers } from "../../processor/registers.ts"
import { errorMessage } from "../../utils/errors.cjs"
import type { Logger } from "../../utils/log.ts"
import type { SpeakingHold } from "../../world/speaking.ts"
import { RecordedValues } from "../../world/recorded-values.ts"
import type { SessionEnding } from "../media-sessions.ts"
import { ChatSession } from "./chat-session.ts"
import type { EndingContext } from "./ending-context.ts"
import { ClassificationSession } from "./classification-session.ts"
import { InterruptRefused, argumentOf, programOf, type BaseSession, type InterruptCause, type SessionKind, type SessionWorld } from "./session.ts"
import { SummarySession } from "./summary-session.ts"
import { TaskSession } from "./task-session.ts"
import { SESSIONS_VIA } from "./via.ts"
import { VoiceCallSession } from "./voice-call-session.ts"
import type { Json } from "../../utils/json.ts"

/** The programs the registry knows by name: the chat, the voice call, and the summaries it launches on endings. */
export type RegistryPrograms = Readonly<{ chat: string; voice: string; summaries: Readonly<{ voice?: Address; recording?: Address }> }>
type Options = Readonly<{ speaking?: SpeakingHold; logger?: Logger; now?: () => string }>

/** A classification session of no owner's own: the registry reads any classification's answers as data. */
class AnyClassification extends ClassificationSession<Record<string, Json>> {
  parse(answers: Record<string, Json>): Record<string, Json> { return answers }
  async onEnded(): Promise<void> { /* A classification's ending is its asker's to read. */ }
}

/** One law for every session's ending, and one place that knows what kind a session is: the registry maps a
 * program to a session class by its name and class, and at every head the world commits it hands each ended session
 * its ending once. The record is the only memory: a publication stands on the chat line under the sessions' via, a
 * summary names its source, so a restart delivers nothing twice. */
export class SessionRegistry implements EndingContext {
  readonly #memory: Memory
  readonly #world: () => SessionWorld
  readonly #programs: RegistryPrograms
  readonly #records: RecordedValues
  readonly speaking: SpeakingHold | undefined
  readonly logger: Logger | undefined
  readonly #now: () => string
  #delivering: Promise<void> = Promise.resolve()
  readonly #summarizing = new Set<string>()
  #unsubscribe: (() => void) | undefined
  #chat: Address | undefined

  constructor(memory: Memory, world: () => SessionWorld, programs: RegistryPrograms, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#programs = programs
    this.#records = new RecordedValues(memory, SESSIONS_VIA)
    this.speaking = options.speaking
    this.logger = options.logger
    this.#now = options.now ?? (() => new Date().toISOString())
  }

  get chat(): Address {
    this.#chat ??= this.#world().sessions()[0]?.sessid
    if (this.#chat === undefined) throw new Error("the machine has no chat line yet")
    return this.#chat
  }

  now(): string { return this.#now() }

  /** The kind of session a program runs as, by its name and class. */
  kindOfProgram(target: Address): SessionKind {
    const descriptor = contextDescriptorAt(this.#memory, target)
    if (descriptor === undefined) return "task"
    if (programClass(descriptor) === "classifier") return "classification"
    if (descriptor.name === this.#programs.chat) return "chat"
    if (descriptor.name === this.#programs.voice) return "voice"
    if (descriptor.name === "recording-summary" || descriptor.name === "voice-summary") return "summary"
    return "task"
  }

  kindOf(identity: Address): SessionKind | undefined {
    const program = programOf(this.#memory, identity)
    return program === undefined ? undefined : this.kindOfProgram(program.target)
  }

  /** How a log line names a session: its address as it is, its kind, and the head of what it was asked, or its
   * program's name where nothing was. One spelling, so a session is followed through the log by one grep. */
  tag(sessid: Address): Readonly<{ session: string; kind?: SessionKind; title?: string }> {
    const program = programOf(this.#memory, sessid)
    if (program === undefined) return { session: sessid.toString() }
    const request = argumentOf(this.#memory, sessid)["request"]
    return { session: sessid.toString(), kind: this.kindOfProgram(program.target), title: typeof request === "string" && request.trim() !== "" ? request.trim().slice(0, 80) : program.name }
  }

  /** Whether a program's sessions are the machine's own, never listed to a model or a person. */
  hidden(target: Address): boolean {
    const kind = this.kindOfProgram(target)
    return kind === "summary" || kind === "classification"
  }

  /** Whether a line is a session its kind holds open from outside the machine; a frame below one is the machine's. */
  held(registers: Pick<Registers, "sessid" | "frame">): boolean {
    return registers.frame === undefined && this.of(registers.sessid)?.held === true
  }

  /** The session a computation is, typed by its program. */
  of(sessid: Address): BaseSession | undefined {
    const program = programOf(this.#memory, sessid)
    if (program === undefined) return undefined
    const world = this.#world
    switch (this.kindOfProgram(program.target)) {
      case "chat": return new ChatSession(this.#memory, world, sessid, program.name)
      case "voice": return new VoiceCallSession(this.#memory, world, sessid, program.name)
      case "summary": return new SummarySession(this.#memory, world, sessid, program.name)
      case "classification": return new AnyClassification(this.#memory, world, sessid, program.name)
      case "task": return new TaskSession(this.#memory, world, sessid, program.name)
    }
  }

  /** The one road that interrupts a session: the person's Stop with no session named is the chat's, a task's Stop
   * and a line's `interrupt` name theirs. What it means, and whether it may be, is the session's own. */
  async interrupt(sessid: Address | undefined, cause?: InterruptCause): Promise<boolean> {
    const session = this.of(sessid ?? this.chat)
    const by = cause?.by ?? "person"
    if (session === undefined || session.hidden) {
      this.logger?.info("session.interrupt.refused", { ...this.tag(sessid ?? this.chat), by, reason: "no_such_session" })
      throw new InterruptRefused("no session a person or a line can interrupt stands at that address")
    }
    try {
      const interrupted = await session.interrupt(cause)
      this.logger?.info("session.interrupted", { ...this.tag(session.sessid), by, ...(cause?.reason === undefined ? {} : { reason: cause.reason.slice(0, 200) }), interrupted })
      return interrupted
    } catch (error) {
      // A refusal is a decision too: who asked, of which session, and why it stood (a call refuses, an ended task has nothing to stop).
      this.logger?.info("session.interrupt.refused", { ...this.tag(session.sessid), by, reason: errorMessage(error).slice(0, 200) })
      throw error
    }
  }

  open(identity: Address): boolean {
    return this.#world().sessions().some(session => session.sessid.equals(identity) && session.status !== "terminal")
  }

  published(id: string): boolean {
    return this.#records.at(this.#world().head).has(id)
  }

  async publish(id: string, value: Address, effect?: Readonly<{ to: Address; content: InputContent; options: InputOptions }>): Promise<boolean> {
    const published = await this.#world().publish(SESSIONS_VIA, head => this.#records.at(head).has(id) ? undefined : { value, ...(effect === undefined ? {} : { effect: { kind: "input" as const, ...effect } }) })
    return published !== undefined
  }

  /** Whether a summary of this source was launched already: read from the record's own sessions, never from the view,
   * which hides the machine's own (desktop 2026-09-19: the view hid the summaries and a call was summarized thirty
   * times). */
  summarized(source: Address): boolean {
    const spelled = reference(source)
    for (const held of this.#world().sessions().slice(1)) {
      const program = programOf(this.#memory, held.sessid)
      if (program === undefined || this.kindOfProgram(program.target) !== "summary") continue
      if (new SummarySession(this.#memory, this.#world, held.sessid, program.name).source() === spelled) return true
    }
    return false
  }

  async summarize(kind: "voice" | "recording", ending: SessionEnding): Promise<void> {
    const target = kind === "voice" ? this.#programs.summaries.voice : this.#programs.summaries.recording
    if (target === undefined) { this.logger?.warn("summary.unavailable", { kind, source: ending.source.toString() }); return }
    // One summary per source in this process, whatever the record says: a source asked for once is never asked again.
    const source = ending.source.toString()
    if (this.#summarizing.has(source)) return
    this.#summarizing.add(source)
    try {
      const sessid = await SummarySession.launch(this.#world(), this.#memory, target, ending)
      if (sessid !== undefined) this.logger?.info("summary.launched", { kind, source: ending.source.toString(), lines: ending.transcript.length, session: sessid.toString() })
    } catch (error) { this.logger?.warn("summary.launch", { kind, source: ending.source.toString(), error: errorMessage(error) }) }
  }

  /** Deliver what has ended, now and at every head the world commits, until stopped. */
  start(): void {
    this.stop()
    this.#unsubscribe = this.#world().subscribe(() => { this.#schedule() })
    this.#schedule()
  }

  stop(): void {
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
  }

  #schedule(): void {
    this.#delivering = this.#delivering.then(() => this.deliver()).catch(error => { this.logger?.warn("sessions.deliver", { error: errorMessage(error) }) })
  }

  /** Every session that has ended: its ending handed to it, once by the record's own memory. */
  async deliver(): Promise<void> {
    const world = this.#world()
    if (world.sessions()[0] === undefined) return
    for (const held of world.sessions().slice(1)) {
      if (held.status !== "terminal") continue
      const session = this.of(held.sessid)
      if (session === undefined) continue
      await session.onEnded(this)
    }
  }
}
