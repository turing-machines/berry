import { randomUUID } from "node:crypto"
import WebSocket from "ws"
import type { Context, Generation, GenerationOptions, LiveEvent, LiveOptions, LiveSession } from "../../../model.ts"
import { LiveFault } from "../../../model.ts"
import { decodeLive, encodeLive, liveContext } from "./live-codec.ts"
import { LiveIngress } from "../live-ingress.ts"

/** Refusals no redial can outlive: the account, the policy or the caller's own duration ended the call. */
const FINAL = /^(?:live_access_ended|live_allowance_ended|live_duration_expired|live_admission_expired|live_model_not_offered|live_rate_expired|invalid_live_duration|invalid_live_message|invalid_live_context|model_request_too_large|budget_exhausted|account_closed|plan_expired|grant_expired|budget_reconciliation_required|live_rate_changed|gemini_ws_(?:1002|1003|1007|1008|1009|1010|4\d{3}))$/
const isFinal = (error: Error): boolean => error instanceof LiveFault && FINAL.test(error.code)
/** A lost wire is redialed within this window; beyond it the session ends with the last cause. */
const RECOVERY_MS = 60_000
/** A redialed wire ends the recovery only once it has stood this long. A handshake alone proves nothing: a provider
 * that admits the dial and fails at once reset the window and the backoff at every answer, and the call redialed a
 * fresh paid operation every 1.8 s, 27 times in 46 s (phone, 2026-09-21T22:53Z). */
const STANDING_MS = 10_000
type Pending = { id: string; context: Context; options: GenerationOptions | undefined; resolve(value: Generation): void; reject(error: Error): void; release(): void }
type Recovery = { since: number; attempt: number; timer: ReturnType<typeof setTimeout> | undefined; standing: ReturnType<typeof setTimeout> | undefined; error: Error }
type Dialed = Readonly<{ wire: WebSocket; rate: LiveSession["rate"] }>

/** Remote Model transport. Graph input occurrences remain owned by its caller. A lost wire, a cancelled or
 * failed generation and a transient refusal never end the session: only the owner's close, a final refusal
 * or an exhausted redial window does. */
export class RemoteLiveSession implements LiveSession {
  readonly rate: LiveSession["rate"]
  readonly #endpoint: string
  readonly #key: string
  readonly #model: string
  readonly #options: LiveOptions
  readonly #occurrences = new Map<string, string>()
  readonly #abort: () => void
  #wire: WebSocket | undefined
  #pending: Pending | undefined
  #sequence = 0
  #lastContext: Context
  #connecting: Promise<void> | undefined
  #recovery: Recovery | undefined
  #ended = false

  private constructor(endpoint: string, key: string, model: string, options: LiveOptions, dialed: Dialed) {
    this.#endpoint = endpoint; this.#key = key; this.#model = model
    this.#options = options
    this.#lastContext = options.context
    this.rate = dialed.rate
    this.#abort = () => this.close()
    options.signal?.addEventListener("abort", this.#abort, { once: true })
    this.#attach(dialed.wire)
    if (options.signal?.aborted) this.close()
  }

  static async open(endpoint: string, key: string, model: string, options: LiveOptions): Promise<LiveSession> {
    options.signal?.throwIfAborted()
    const dialed = await RemoteLiveSession.#dial(endpoint, key, model, options, options.context)
    return new RemoteLiveSession(endpoint, key, model, options, dialed)
  }

  /** One wire, one fresh paid operation. The remote side admits before the first event flows. */
  static #dial(endpoint: string, key: string, model: string, options: LiveOptions, context: Context): Promise<Dialed> {
    const url = new URL(endpoint)
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) throw new Error("live inference requires HTTPS")
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    url.pathname = `${url.pathname.replace(/\/$/, "")}/live`
    const wire = new WebSocket(url, { headers: { authorization: `Bearer ${key}` }, handshakeTimeout: 15_000, maxPayload: 8 * 1024 * 1024, followRedirects: false })
    wire.on("error", () => {}) // Terminating an unfinished handshake emits an asynchronous error.
    return new Promise((resolve, reject) => {
      // A Cloud that does not answer is a reviewed code the person can act on, not a private failure of the model.
      const fail = () => { cleanup(); wire.terminate(); reject(new LiveFault("live_unreachable")) }
      const timer = setTimeout(fail, 30_000)
      const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener("abort", fail); wire.removeListener("error", fail); wire.removeListener("close", fail); wire.removeListener("message", ready) }
      const ready = (data: WebSocket.RawData) => {
        try {
          const message = decodeLive(data.toString()) as Record<string, any>
          if (message.type === "error") throw new LiveFault(String(message.code))
          if (message.type !== "ready" || ![16000, 24000, 48000].includes(message.rate?.input) || ![16000, 24000, 48000].includes(message.rate?.output)) throw new Error("invalid live handshake")
          cleanup()
          resolve({ wire, rate: message.rate })
        } catch (error) { cleanup(); wire.terminate(); reject(error) }
      }
      wire.once("message", ready)
      wire.once("error", fail)
      wire.once("close", fail)
      options.signal?.addEventListener("abort", fail, { once: true })
      wire.once("open", () => {
        try { wire.send(encodeLive({ type: "open", operation: randomUUID(), model, context: liveContext(context), voice: options.voice, maxDurationMs: options.maxDurationMs, ...(options.languages === undefined ? {} : { languages: [...options.languages] }) })) }
        catch { fail() }
      })
    })
  }

  #attach(wire: WebSocket): void {
    this.#wire = wire
    const ingress = new LiveIngress(error => { if (this.#wire === wire) this.#end(error) })
    wire.on("message", (data, binary) => ingress.push(Buffer.byteLength(data.toString()), async () => {
      if (this.#ended || this.#wire !== wire) return
      try {
        if (binary) throw new Error("unexpected live binary message")
        const message = decodeLive(data.toString()) as Record<string, any>
        if (message.type === "input" && typeof message.text === "string" && typeof message.id === "string") {
          if (this.#occurrences.size >= 4096) throw new Error("live input capacity exceeded")
          // Words the record refuses are dropped, never a hangup; the remote side keeps its own context of them.
          let address: string
          try { address = await this.#options.onInput(message.text, message.passage === true ? { passage: true } : undefined) } catch { return }
          if (this.#ended) return
          this.#occurrences.set(address, message.id)
        } else if (message.type === "event") {
          const event = message.event as LiveEvent
          if (event.kind === "end") {
            // A reviewed code travels as the fault it names, so a final one ends this session instead of redialing it.
            const code = typeof message.error === "string" ? message.error : undefined
            this.#recover(code !== undefined && /^[a-z][a-z0-9_]{0,79}$/.test(code) ? new LiveFault(code) : new Error(code ?? "live session ended remotely"))
          }
          else this.#options.onEvent(event)
        } else if (message.type === "generation") {
          // A reply for a generation no longer pending, or for an earlier one, is stale.
          const pending = this.#pending
          if (!pending || (message.id !== undefined && message.id !== pending.id)) return
          this.#pending = undefined
          pending.release()
          if (typeof message.error === "string") pending.reject(new LiveFault(message.error))
          else pending.resolve(message.value as Generation)
        } else if (message.type === "error") this.#recover(new LiveFault(String(message.code)))
        else throw new Error("unexpected live message")
      } catch (error) { this.#end(error instanceof Error ? error : new Error("live protocol failed")) }
    }))
    wire.on("error", () => { if (this.#wire === wire) this.#recover(new Error("live connection failed")) })
    wire.on("close", () => { if (this.#wire === wire) this.#recover(new Error("live connection closed")) })
  }

  input(pcm: Uint8Array): void {
    // Sound during a redial is dropped, never a reason to hang up.
    if (!this.#ended && this.#wire?.readyState === WebSocket.OPEN) this.#send({ type: "audio", data: pcm })
  }

  generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation> {
    if (this.#ended || this.#pending) return Promise.reject(new Error("live generation is unavailable"))
    signal?.throwIfAborted()
    const id = `g${++this.#sequence}`
    this.#lastContext = context
    return new Promise((resolve, reject) => {
      // Cancelling or timing out fails only this generation: the remote side is told and the session stays.
      const cancel = (error: Error) => {
        if (this.#pending?.id !== id) return
        this.#pending = undefined
        release()
        if (this.#wire?.readyState === WebSocket.OPEN) this.#send({ type: "cancel", id })
        reject(error)
      }
      const abort = () => cancel(new Error("live generation cancelled", { cause: signal?.reason }))
      const timer = setTimeout(() => cancel(new Error("live generation timed out")), Math.min(options?.generationWallMs ?? 300_000, 300_000))
      const release = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort) }
      this.#pending = { id, context, options, resolve, reject, release }
      signal?.addEventListener("abort", abort, { once: true })
      if (this.#wire === undefined) void this.#reconnect().catch(() => undefined)
      else this.#flush()
    })
  }

  /** Sends the pending generation on the current wire. Speech occurrences are the remote side's own ids. */
  #flush(): void {
    const pending = this.#pending
    if (!pending || this.#wire === undefined) return
    const context = { ...pending.context, messages: pending.context.messages.map(message => message.event && this.#occurrences.has(message.event)
      ? { ...message, event: this.#occurrences.get(message.event)! } : message) }
    this.#send({ type: "generate", id: pending.id, context: liveContext(context), options: pending.options })
  }

  #send(value: unknown): void {
    const wire = this.#wire
    if (wire === undefined) return
    if (wire.readyState !== WebSocket.OPEN || wire.bufferedAmount > 8 * 1024 * 1024) { this.#recover(new Error("live transport capacity exceeded")); return }
    try { wire.send(encodeLive(value)) } catch (error) { this.#end(error instanceof Error ? error : new Error("live encoding failed")) }
  }

  #reconnect(): Promise<void> {
    return this.#connecting ??= RemoteLiveSession.#dial(this.#endpoint, this.#key, this.#model, this.#options, this.#lastContext).then(dialed => {
      if (this.#ended) { dialed.wire.terminate(); return }
      if (dialed.rate.input !== this.rate.input || dialed.rate.output !== this.rate.output) { dialed.wire.terminate(); this.#end(new LiveFault("live_rate_changed")); return }
      const recovery = this.#recovery
      if (recovery) {
        clearTimeout(recovery.timer)
        clearTimeout(recovery.standing)
        recovery.standing = setTimeout(() => { if (this.#recovery === recovery && this.#wire === dialed.wire) this.#recovery = undefined }, STANDING_MS)
        recovery.standing.unref()
      }
      this.#attach(dialed.wire)
      this.#flush()
    }, error => { this.#recover(error instanceof Error ? error : new Error(String(error))); throw error })
      .finally(() => { this.#connecting = undefined })
  }

  /** Drops the wire and redials with backoff. Sound already sent is stale, so the listener hears a cut. */
  #recover(error: Error): void {
    if (this.#ended) return
    if (isFinal(error)) { this.#end(error); return }
    if (this.#wire !== undefined) {
      const wire = this.#wire
      this.#wire = undefined
      wire.terminate()
      try {
        this.#options.onEvent({ kind: "trace", event: "cut", data: { reason: `remote_redial: ${error.message.slice(0, 160)}` } })
        this.#options.onEvent({ kind: "cut" })
      } catch { /* A failed observer cannot keep the session from redialing. */ }
    }
    if (this.#recovery === undefined) this.#recovery = { since: performance.now(), attempt: 0, timer: undefined, standing: undefined, error }
    else { clearTimeout(this.#recovery.standing); this.#recovery.error = error }
    this.#schedule()
  }

  #schedule(): void {
    const recovery = this.#recovery
    if (recovery === undefined || this.#ended) return
    clearTimeout(recovery.timer)
    if (performance.now() - recovery.since > RECOVERY_MS) { this.#end(recovery.error); return }
    const wait = Math.min(5000, 250 * 2 ** recovery.attempt++)
    recovery.timer = setTimeout(() => {
      if (this.#ended || this.#wire !== undefined || this.#connecting !== undefined) return
      void this.#reconnect().catch(() => undefined)
    }, wait)
    recovery.timer.unref()
  }

  #end(error?: Error): void {
    if (this.#ended) return
    this.#ended = true
    this.#options.signal?.removeEventListener("abort", this.#abort)
    if (this.#recovery) { clearTimeout(this.#recovery.timer); clearTimeout(this.#recovery.standing); this.#recovery = undefined }
    const pending = this.#pending
    this.#pending = undefined
    pending?.release()
    pending?.reject(error ?? new Error("live session ended"))
    const wire = this.#wire
    this.#wire = undefined
    wire?.terminate()
    this.#options.onEvent({ kind: "end", ...(error ? { error } : {}) })
  }
  close(): void { this.#end() }
}
