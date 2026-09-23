import type { Address } from "../memory/address.ts"
import { contextDescriptorAt, readContextDescriptor } from "../processor/context-descriptor.ts"
import { historyEvents, spokenIn } from "../processor/history.ts"
import type { Json } from "../utils/json.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, Generation, LiveOptions, LiveSession, MessagePart, Model } from "../model.ts"
import { LiveFault } from "../model.ts"
import type { VoiceCall, VoiceCallOptions } from "../world/voice-call.ts"
import type { AudioSource } from "../world/media.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { parseReference, reference } from "../processor/references.ts"
import { contextInvocation, type Registers } from "../processor/registers.ts"
import type { World } from "../world/world.ts"
import { voiceCallHistory } from "./voice-call-history.ts"
import { MediaSessions, type MediaSessionLifecycle } from "./media-sessions.ts"

/** Closing media records its outcome. Subsequent routines read the execution through on_stop. */
const callResult = (memory: Memory, head: Address, sessid: Address, reason: string, code?: string): Address => {
  const value = appendValue(memory, { source: reference(head), session: reference(sessid),
    status: "ended", reason, ...(code === undefined ? {} : { code }) })
  return appendContent(memory, [{ kind: "data", address: value, mediaType: "application/json" }])
}

export type LiveModels = Readonly<{
  openLive(name: string, options: LiveOptions): Promise<LiveSession>
}>

/** A voice call receives words and file references; media inspection belongs to its tasks.
 * Project before opening or advancing any local/remote provider: a returned 945 KB JPEG
 * expanded past the JSON request bound and ended a phone call (2026-09-23). */
const voiceContext = (context: Context): Context => ({
  ...context,
  messages: context.messages.map(message => ({
    ...message,
    content: message.content.map((part): MessagePart => part.kind === "text" || part.mediaType === "application/json" || part.mediaType.startsWith("text/") ? part : {
      kind: "text",
      text: `[File: ${part.name === undefined ? "" : `${part.name}, `}${part.mediaType}, ${part.data.byteLength} bytes, at sha256:${part.address}. Contents are not included in this voice call. Delegate inspection to a task.]`,
    }),
  })),
})

/** Owns ephemeral media resources, never a second writable computation head. */
export class VoiceCalls extends MediaSessions<BoundVoiceCall, VoiceCallOptions> {
  readonly #memory: Memory
  readonly #world: World
  readonly #target: Address
  readonly #models: LiveModels | undefined
  readonly #name: string
  readonly #isTarget: ((target: Address) => boolean) | undefined
  readonly #summary: Address | undefined
  #startingModel: string | undefined
  protected readonly refusal = "live inference is unavailable in this composition"
  protected readonly noun = "call"
  protected readonly maxDurationMs = 30 * 60_000
  protected readonly durationWords = "call duration must be between 1 ms and 30 minutes"

  get offered(): boolean { return this.#models !== undefined }
  /** The call context's name: the name its sessions carry. */
  get name(): string { return this.#name }

  constructor(memory: Memory, world: World, target: Address, models?: LiveModels, isTarget?: (target: Address) => boolean, summary?: Address) {
    super()
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#models = models
    this.#isTarget = isTarget
    this.#summary = summary
    this.#name = readContextDescriptor(memory, target).name
  }

  protected async open(options: VoiceCallOptions, lifecycle: MediaSessionLifecycle): Promise<BoundVoiceCall> {
    this.#startingModel = options.model
    const sessid = options.sessid === undefined ? await this.#world.launch(this.#target, appendValue(this.#memory, { conversation: voiceCallHistory(this.#memory, this.#world.head, target => this.#reserved(target)) })) : parseReference(options.sessid, "media session")
    const execution = this.#world.execution(sessid)
    if (execution === undefined || execution.status === "terminal" || execution.control !== undefined || !this.#reserved(contextInvocation(this.#memory, execution.registers).target)) throw new Error("call requires an open voice invocation")
    return new BoundVoiceCall(this.#memory, this.#world, sessid, this.#models!, options, lifecycle, this.#summary)
  }

  owns(sessid: Address): boolean { return this.current?.identity.equals(sessid) === true }

  select(target: Address, registers: Registers): Model | undefined {
    if (!this.#reserved(target)) return undefined
    const starting = this.starting
    if (starting) return { generate: async (context, signal) => {
      const call = await starting
      if (registers.frame !== undefined || !registers.sessid.equals(call.identity)) throw new Error("live computation has no active media owner")
      return call.generate(context, signal)
    } }
    const call = this.current
    if (call !== undefined && registers.frame === undefined && registers.sessid.equals(call.identity)) return call
    return { generate: async (context, signal) => {
      if (registers.frame !== undefined) throw new Error("live media requires an independent invocation")
      const attached = await this.attached(call => call.identity.equals(registers.sessid), signal)
      return attached.generate(context, signal)
    } }
  }

  modelName(registers: Registers): string | undefined {
    if (this.starting && registers.frame === undefined && this.#reserved(contextInvocation(this.#memory, registers).target)) return this.#startingModel
    const call = this.current
    return call !== undefined && registers.frame === undefined && registers.sessid.equals(call.identity) ? call.modelName : undefined
  }

  #reserved(target: Address): boolean { return target.equals(this.#target) || this.#isTarget?.(target) === true }

  /** A durable session can survive its socket; recovery never recreates that socket. */
  async recover(): Promise<void> {
    if (this.#world.busy || this.current !== undefined) throw new Error("live recovery requires an idle composition")
    const orphaned = this.#world.sessions().filter(session => {
      const origin = readEvent(this.#memory, session.sessid)
      if (session.status === "terminal" || origin.kind !== "origin" || !this.#reserved(origin.target)) return false
      return this.#world.execution(session.sessid)?.control === undefined
    }).map(session => session.sessid)
    if (!orphaned.length) return
    for (const sessid of orphaned) {
      const head = this.#world.execution(sessid)!.registers.head
      await this.#world.complete(sessid, callResult(this.#memory, head, sessid, "media_owner_lost"), { resume: false })
    }
  }
}

class BoundVoiceCall implements VoiceCall, Model {
  readonly identity: Address
  readonly sessid: string
  readonly ready: Promise<LiveSession["rate"]>
  readonly #memory: Memory
  readonly #world: World
  readonly #models: LiveModels
  readonly #options: VoiceCallOptions
  readonly #summary: Address | undefined
  readonly #lifecycle: MediaSessionLifecycle
  readonly #controller = new AbortController()
  readonly #unsubscribe: () => void
  readonly #timer: ReturnType<typeof setTimeout> | undefined
  #resolve!: (rate: LiveSession["rate"]) => void
  #reject!: (error: Error) => void
  #opening: Promise<LiveSession> | undefined
  #session: LiveSession | undefined
  #ending: Promise<boolean> | undefined
  #retired = false

  constructor(memory: Memory, world: World, identity: Address, models: LiveModels, options: VoiceCallOptions, lifecycle: MediaSessionLifecycle, summary?: Address) {
    this.#summary = summary
    this.#memory = memory
    this.#world = world
    this.identity = identity
    this.sessid = reference(identity)
    this.#models = models
    this.#options = options
    this.#lifecycle = lifecycle
    this.ready = new Promise((resolve, reject) => { this.#resolve = resolve; this.#reject = reject })
    void this.ready.catch(() => undefined)
    this.#unsubscribe = world.subscribe(() => {
      const state = world.execution(identity)
      if (state === undefined || state.status === "terminal") this.#retire()
    })
    if (options.maxDurationMs !== undefined) {
      this.#timer = setTimeout(() => { void this.#end("duration_limit").catch(() => undefined) }, options.maxDurationMs)
      this.#timer.unref()
    }
  }

  get modelName(): string { return this.#options.model }

  input(pcm16: Uint8Array, source: AudioSource): void {
    if (this.#retired || this.#ending !== undefined) throw new Error("call is closed")
    if (this.#session === undefined) throw new Error("call is not ready")
    // A call hears the person; what their computer plays is no turn of theirs.
    if (source !== "microphone") return
    this.#session.input(pcm16)
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    if (this.#retired) throw new Error("call is closed")
    context = voiceContext(context)
    this.#opening ??= this.#open(context, signal)
    const session = await this.#opening
    return session.generate(context, signal)
  }

  async #open(context: Context, signal?: AbortSignal): Promise<LiveSession> {
    // The media session lives as long as the call: a cancelled run fails only its
    // own generation, which the session receives as that generation's signal.
    const lifetime = this.#controller.signal
    if (lifetime.aborted) lifetime.throwIfAborted()
    signal?.throwIfAborted()
    try {
      const session = await this.#models.openLive(this.#options.model, {
        context, signal: lifetime,
        ...(this.#options.maxDurationMs === undefined ? {} : { maxDurationMs: this.#options.maxDurationMs }),
        ...(this.#options.voice === undefined ? {} : { voice: this.#options.voice }),
        ...(this.#options.languages === undefined ? {} : { languages: this.#options.languages }),
        onInput: async (text, heard) => {
          if (this.#retired || this.#ending !== undefined) throw new Error("call is closed")
          // A passage of a hearing still going on is recorded and wakes nobody: the answer belongs to its end.
          const delivered = await this.#world.acceptTo(this.identity, [{ kind: "text", text }], { origin: { via: "call" }, ...(heard?.passage === true ? { wake: false as const } : {}) })
          return reference(delivered)
        },
        onEvent: event => {
          if (this.#retired) return
          if (event.kind === "end") {
            void this.#end("provider_ended", event.error).catch(() => undefined)
            return
          }
          try { this.#options.onEvent(event) }
          catch (error) {
            void this.#end("media_failed", error instanceof Error ? error : new Error("media observer failed")).catch(() => undefined)
          }
        },
      })
      if (this.#retired || lifetime.aborted) { session.close(); throw new Error("call closed during setup") }
      this.#session = session
      this.#resolve(session.rate)
      return session
    } catch (error) {
      void this.#end("setup_failed", error instanceof Error ? error : new Error("live setup failed")).catch(() => undefined)
      throw error
    }
  }

  close(): Promise<boolean> { return this.#end("hangup") }

  #end(reason: string, error?: Error): Promise<boolean> {
    if (this.#ending !== undefined) return this.#ending
    // A provider end after the world stopped still releases the resource; the stopped world cannot be read.
    let head = this.identity
    try { head = this.#world.execution(this.identity)?.registers.head ?? this.identity } catch { /* Machine stopped: finish from the origin. */ }
    const content = callResult(this.#memory, head, this.identity, reason, error instanceof LiveFault ? error.code : undefined)
    // Defer finish until the promise is installed: abort/SDK callbacks may reenter.
    this.#ending = Promise.resolve().then(async () => {
      const ended = await this.#world.complete(this.identity, content)
      if (ended) this.#summarize(head)
      return ended
    })
    this.#retire(error)
    return this.#ending
  }

  /** The report of what was said is the machine's own routine, launched on the chat's line once the call has ended
   * and only when someone spoke: the call's session ends at the hangup, and the report reaches the chat as any of the
   * machine's own work does. As the call's own stop continuation it kept the call "in progress", a typing indicator
   * in its transcript, for as long as its generation took: nine minutes under a provider's 429s (phone, 2026-09-21). */
  #summarize(head: Address): void {
    if (this.#summary === undefined) return
    let history: Json[]
    try { history = historyEvents(this.#memory, head, undefined, { toolName: tool => contextDescriptorAt(this.#memory, tool)?.name }) } catch { return }
    if (!spokenIn(history)) return
    void this.#world.launch(this.#summary, appendValue(this.#memory, { history })).catch(() => { /* A world that stopped reports nothing of a call already ended. */ })
  }

  #retire(error?: Error): void {
    if (this.#retired) return
    this.#retired = true
    clearTimeout(this.#timer)
    this.#unsubscribe()
    this.#reject(error ?? new Error("call is closed"))
    this.#controller.abort(error ?? new Error("call is closed"))
    this.#session?.close()
    this.#lifecycle.released()
    try { this.#options.onEvent({ kind: "end", ...(error === undefined ? {} : { error }) }) }
    catch { /* An ended media observer cannot retain the call resource. */ }
  }
}
