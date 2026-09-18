import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, Generation, LiveOptions, LiveSession, Model } from "../model.ts"
import { LiveFault } from "../model.ts"
import type { Call, CallOptions } from "../world/call.ts"
import { appendValue } from "../processor/invocation.ts"
import { contextDescriptorAt, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { contextInvocation, type Registers } from "../processor/registers.ts"
import type { World } from "../world/world.ts"
import { callHistory } from "./call-history.ts"
import { MediaSessions, type MediaSessionLifecycle, type SummaryRequest } from "./media-sessions.ts"
import { lineTranscript } from "./summaries.ts"
import { floor } from "./floor.ts"

export type LiveModels = Readonly<{
  openLive(name: string, options: LiveOptions): Promise<LiveSession>
}>

/** Owns ephemeral media resources, never a second writable computation head. */
export class LiveCalls extends MediaSessions<BoundCall, CallOptions> {
  readonly #memory: Memory
  readonly #world: World
  readonly #target: Address
  readonly #models: LiveModels | undefined
  readonly #name: string
  #startingModel: string | undefined
  protected readonly refusal = "live inference is unavailable in this composition"
  protected readonly noun = "call"
  protected readonly maxDurationMs = 30 * 60_000
  protected readonly durationWords = "call duration must be between 1 ms and 30 minutes"

  get offered(): boolean { return this.#models !== undefined }
  /** The call context's name: the name its sessions carry. */
  get name(): string { return this.#name }

  constructor(memory: Memory, world: World, target: Address, models?: LiveModels, summarize?: SummaryRequest) {
    super(summarize)
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#models = models
    this.#name = readContextDescriptor(memory, target).name
  }

  protected async open(options: CallOptions, lifecycle: MediaSessionLifecycle): Promise<BoundCall> {
    this.#startingModel = options.model
    const sessid = await this.#world.launch(this.#target, appendValue(this.#memory, { conversation: callHistory(this.#memory, this.#world.head, target => this.#reserved(target)) }))
    return new BoundCall(this.#memory, this.#world, sessid, this.#models!, options, lifecycle)
  }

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
    // Restoring graph state cannot resurrect a microphone or spend a new grant.
    return { generate: async () => { throw new Error("live computation has no active media owner; only the user's Call control can open media. Do not invoke this descriptor again. Continue any delegated work in its owning computation") } }
  }

  modelName(registers: Registers): string | undefined {
    if (this.starting && registers.frame === undefined && this.#reserved(contextInvocation(this.#memory, registers).target)) return this.#startingModel
    const call = this.current
    return call !== undefined && registers.frame === undefined && registers.sessid.equals(call.identity) ? call.modelName : undefined
  }

  #reserved(target: Address): boolean { return target.equals(this.#target) || contextDescriptorAt(this.#memory, target)?.name === this.#name }

  /** A durable session can survive its socket; recovery never recreates that socket. */
  async recover(): Promise<void> {
    if (this.#world.busy || this.current !== undefined) throw new Error("live recovery requires an idle composition")
    const orphaned = this.#world.sessions().filter(session => {
      const origin = readEvent(this.#memory, session.sessid)
      return session.status !== "terminal" && origin.kind === "origin" && this.#reserved(origin.target)
    }).map(session => session.sessid)
    if (!orphaned.length) return
    const value = appendValue(this.#memory, { status: "ended", reason: "media_owner_lost" })
    const content = appendContent(this.#memory, [{ kind: "data", address: value, mediaType: "application/json" }])
    for (const sessid of orphaned) await this.#world.finish(sessid, content, { resume: false })
  }
}

class BoundCall implements Call, Model {
  readonly identity: Address
  readonly sessid: string
  readonly ready: Promise<LiveSession["rate"]>
  readonly #memory: Memory
  readonly #world: World
  readonly #models: LiveModels
  readonly #options: CallOptions
  readonly #lifecycle: MediaSessionLifecycle
  #words = 0
  readonly #controller = new AbortController()
  readonly #unsubscribe: () => void
  readonly #timer: ReturnType<typeof setTimeout> | undefined
  #resolve!: (rate: LiveSession["rate"]) => void
  #reject!: (error: Error) => void
  #opening: Promise<LiveSession> | undefined
  #session: LiveSession | undefined
  #ending: Promise<boolean> | undefined
  #retired = false

  constructor(memory: Memory, world: World, identity: Address, models: LiveModels, options: CallOptions, lifecycle: MediaSessionLifecycle) {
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

  input(pcm16: Uint8Array): void {
    if (this.#retired || this.#ending !== undefined) throw new Error("call is closed")
    if (this.#session === undefined) throw new Error("call is not ready")
    this.#session.input(pcm16)
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    if (this.#retired) throw new Error("call is closed")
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
        onInput: async (text, speaker) => {
          if (this.#retired || this.#ending !== undefined) throw new Error("call is closed")
          // The floor decides whose words the machine answers: the person's, and anyone's that address it by name, wake
          // the call and are its turn; every other voice stands on the line as evidence the model has heard, waking
          // nothing, kept for the summary.
          const taken = floor(speaker, text) === "turn"
          const delivered = await this.#world.acceptTo(this.identity, [{ kind: "text", text }],
            { origin: { via: "call", ...(speaker === undefined ? {} : { speaker }) }, ...(taken ? {} : { wake: false as const }) })
          if (taken) this.#words++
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
    const value = appendValue(this.#memory, { status: "ended", reason, conversation: callHistory(this.#memory, head, () => false), ...(error instanceof LiveFault ? { code: error.code } : {}) })
    const content = appendContent(this.#memory, [{ kind: "data", address: value, mediaType: "application/json" }])
    // Defer finish until the promise is installed: abort/SDK callbacks may reenter.
    this.#ending = Promise.resolve().then(async () => {
      const finished = await this.#world.finish(this.identity, content)
      // What a call with the person's words in it leaves: its fixed execution head and the words as lines.
      if (this.#words > 0) {
        let source = head
        try { source = this.#world.execution(this.identity)?.registers.head ?? head } catch { /* A stopped world keeps the head it had. */ }
        let transcript: string[] = []
        try { transcript = lineTranscript(this.#memory, source) } catch { /* A stopped world hands over no transcript. */ }
        this.#lifecycle.ended({ source, link: `session:${this.sessid}`, transcript, named: { session: this.sessid } })
      }
      return finished
    })
    this.#retire(error)
    return this.#ending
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
