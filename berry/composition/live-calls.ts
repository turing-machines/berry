import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, Generation, LiveOptions, LiveSession, Model } from "../model.ts"
import { LiveFault } from "../model.ts"
import type { Call, CallOptions } from "../world/call.ts"
import { appendValue } from "../processor/invocation.ts"
import { contextDescriptorAt, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import type { Registers } from "../processor/registers.ts"
import type { World } from "../world/world.ts"
import { callHistory } from "./call-history.ts"

export type LiveModels = Readonly<{
  openLive(name: string, options: LiveOptions): Promise<LiveSession>
}>

/** Owns ephemeral media resources, never a second writable computation head. */
export class LiveCalls {
  readonly #memory: Memory
  readonly #world: World
  readonly #target: Address
  readonly #models: LiveModels | undefined
  readonly #name: string
  #active: BoundCall | undefined

  constructor(memory: Memory, world: World, target: Address, models?: LiveModels) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#models = models
    this.#name = readContextDescriptor(memory, target).name
  }

  start(options: CallOptions): Call {
    if (this.#models === undefined) throw new Error("live inference is unavailable in this composition")
    if (this.#active !== undefined) throw new Error("a call is already active")
    const duration = options.maxDurationMs
    if (duration !== undefined && (!Number.isSafeInteger(duration) || duration < 1 || duration > 30 * 60_000)) throw new Error("call duration must be between 1 ms and 30 minutes")
    const selected = this.#world.invoke(this.#target, appendValue(this.#memory, { conversation: callHistory(this.#memory, this.#world.head, target => this.#reserved(target)) }))
    const event = readEvent(this.#memory, selected)
    if (event.kind !== "selection") throw new Error("voice invocation did not select a frame")
    const call = new BoundCall(this.#memory, this.#world, event.head, this.#models, options, () => {
      if (this.#active === call) this.#active = undefined
    })
    this.#active = call
    return call
  }

  select(target: Address, registers: Registers): Model | undefined {
    if (!this.#reserved(target)) return undefined
    const call = this.#active
    if (call !== undefined && registers.frame?.equals(call.identity)) return call
    // Restoring graph state cannot resurrect a microphone or spend a new grant.
    return { generate: async () => { throw new Error("live computation has no active media owner; only the user's Call control can open media. Do not invoke this descriptor again. Continue any delegated work in its owning computation") } }
  }

  modelName(registers: Registers): string | undefined {
    const call = this.#active
    return call !== undefined && registers.frame?.equals(call.identity) ? call.modelName : undefined
  }

  #reserved(target: Address): boolean { return target.equals(this.#target) || contextDescriptorAt(this.#memory, target)?.name === this.#name }

  /** A durable frame can survive its socket; recovery never recreates that socket. */
  async recover(): Promise<void> {
    if (this.#world.busy || this.#active !== undefined) throw new Error("live recovery requires an idle composition")
    const pending = [...(this.#world.execution()?.children ?? [])]
    const orphaned: Address[] = []
    while (pending.length > 0) {
      const child = pending.pop()!
      if (this.#reserved(child.tool)) orphaned.push(child.frame)
      else pending.push(...(this.#world.execution(child.frame)?.children ?? []))
    }
    if (!orphaned.length) return
    const value = appendValue(this.#memory, { status: "ended", reason: "media_owner_lost" })
    const content = appendContent(this.#memory, [{ kind: "data", address: value, mediaType: "application/json" }])
    for (const frame of orphaned) await this.#world.finish(frame, content, { resume: false })
  }

  async shutdown(): Promise<void> { await this.#active?.close() }
}

class BoundCall implements Call, Model {
  readonly identity: Address
  readonly frame: string
  readonly ready: Promise<LiveSession["rate"]>
  readonly modelName: string
  readonly #memory: Memory
  readonly #world: World
  readonly #models: LiveModels
  readonly #options: CallOptions
  readonly #released: () => void
  readonly #controller = new AbortController()
  readonly #unsubscribe: () => void
  readonly #timer: ReturnType<typeof setTimeout> | undefined
  #resolve!: (rate: LiveSession["rate"]) => void
  #reject!: (error: Error) => void
  #opening: Promise<LiveSession> | undefined
  #session: LiveSession | undefined
  #ending: Promise<boolean> | undefined
  #retired = false

  constructor(memory: Memory, world: World, identity: Address, models: LiveModels, options: CallOptions, released: () => void) {
    this.#memory = memory
    this.#world = world
    this.identity = identity
    this.frame = reference(identity)
    this.#models = models
    this.#options = options
    this.modelName = options.model
    this.#released = released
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
    const lifetime = signal === undefined ? this.#controller.signal : AbortSignal.any([signal, this.#controller.signal])
    const abort = () => this.#retire()
    lifetime.addEventListener("abort", abort, { once: true })
    if (lifetime.aborted) { abort(); lifetime.throwIfAborted() }
    try {
      const session = await this.#models.openLive(this.#options.model, {
        context, signal: lifetime,
        ...(this.#options.maxDurationMs === undefined ? {} : { maxDurationMs: this.#options.maxDurationMs }),
        ...(this.#options.voice === undefined ? {} : { voice: this.#options.voice }),
        onInput: text => {
          if (this.#retired || this.#ending !== undefined) throw new Error("call is closed")
          const delivered = this.#world.acceptTo(this.identity, [{ kind: "text", text }])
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
    const head = this.#world.execution(this.identity)?.registers.head ?? this.identity
    const value = appendValue(this.#memory, { status: "ended", reason, conversation: callHistory(this.#memory, head, () => false), ...(error instanceof LiveFault ? { code: error.code } : {}) })
    const content = appendContent(this.#memory, [{ kind: "data", address: value, mediaType: "application/json" }])
    // Defer finish until the promise is installed: abort/SDK callbacks may reenter.
    this.#ending = Promise.resolve().then(() => this.#world.finish(this.identity, content))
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
    this.#released()
    try { this.#options.onEvent({ kind: "end", ...(error === undefined ? {} : { error }) }) }
    catch { /* An ended media observer cannot retain the call resource. */ }
  }
}
