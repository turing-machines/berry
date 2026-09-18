import type { LiveServerMessage, Session } from "@google/genai"
import { GeminiLiveConnection, type GeminiConnectionOptions } from "./live-connection.ts"

/** Planned vendor connection rollover retains the native session and tool IDs.
 * Only a fresh resumable checkpoint permits handoff; arbitrary failures are not replayed. */
export class GeminiLiveTransport {
  readonly #options: GeminiConnectionOptions
  #wire: GeminiLiveConnection | undefined
  #checkpoint: string | undefined
  #goAway = false
  #rotating = false
  #closed = false
  #queue: ((wire: GeminiLiveConnection) => void)[] = []
  #bytes = 0
  #generation = 0
  #sentAt = performance.now()

  private constructor(options: GeminiConnectionOptions) { this.#options = options }
  static async open(options: GeminiConnectionOptions): Promise<GeminiLiveTransport> {
    const transport = new GeminiLiveTransport(options)
    await transport.#connect()
    return transport
  }

  async #connect(handle?: string): Promise<void> {
    const generation = ++this.#generation
    const wire = await GeminiLiveConnection.open({ ...this.#options,
      config: { ...this.#options.config, sessionResumption: handle === undefined ? {} : { handle } },
      event: event => { if (!this.#closed && generation === this.#generation) this.#event(event) },
      fault: error => { if (!this.#closed && generation === this.#generation) this.#fail(error) },
    })
    if (this.#closed) { wire.close(); throw new Error("Gemini transport closed during connection") }
    this.#wire = wire
    this.#rotating = false
    this.#sentAt = performance.now()
    const queue = this.#queue
    this.#queue = []
    this.#bytes = 0
    for (const send of queue) send(wire)
  }

  #event(event: LiveServerMessage): void {
    if (event.sessionResumptionUpdate) {
      const checkpoint = event.sessionResumptionUpdate
      this.#checkpoint = checkpoint.resumable && checkpoint.newHandle ? checkpoint.newHandle : undefined
    }
    if (event.goAway) this.#goAway = true
    // Usage, transcripts and native calls land before their checkpoint rotates.
    this.#options.event(event)
    if (!this.#closed && this.#goAway && this.#checkpoint && !this.#rotating) {
      const handle = this.#checkpoint
      this.#checkpoint = undefined
      this.#goAway = false
      this.#rotating = true
      this.#wire?.close()
      this.#wire = undefined
      void this.#connect(handle).catch(error => this.#fail(error instanceof Error ? error : new Error("Gemini session renewal failed")))
    }
  }

  #send(value: unknown, send: (wire: GeminiLiveConnection) => void): void {
    if (this.#closed) throw new Error("Gemini transport is closed")
    // Sending after a checkpoint makes it stale until the provider acknowledges
    // another resumable state. Never roll tools back to a previous checkpoint.
    this.#checkpoint = undefined
    this.#sentAt = performance.now()
    if (this.#wire) { send(this.#wire); return }
    this.#bytes += Buffer.byteLength(JSON.stringify(value))
    if (this.#queue.length >= 256 || this.#bytes > 2_097_152) { this.#fail(new Error("Gemini renewal input queue exceeded")); return }
    this.#queue.push(send)
  }
  input(value: Parameters<Session["sendRealtimeInput"]>[0]): void { this.#send(value, wire => wire.input(value)) }
  content(value: Parameters<Session["sendClientContent"]>[0]): void { this.#send(value, wire => wire.content(value)) }
  tools(value: Parameters<Session["sendToolResponse"]>[0]): void { this.#send(value, wire => wire.tools(value)) }
  /** How long the provider has heard nothing from this side: what a keepalive measures. */
  get idleMs(): number { return performance.now() - this.#sentAt }
  close(): void { this.#closed = true; this.#generation++; this.#wire?.close(); this.#wire = undefined; this.#queue = []; this.#bytes = 0 }
  #fail(error: Error): void { if (this.#closed) return; this.close(); this.#options.fault(error) }
}
