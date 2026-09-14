import { Worker } from "node:worker_threads"
import { LiveFault } from "../../../model.ts"
import type { LiveConnectConfig, LiveServerMessage, Session } from "@google/genai"

export type GeminiConnectionOptions = Readonly<{ key: string; model: string; endpoint?: string; config: LiveConnectConfig; timeoutMs: number;
  signal: AbortSignal; event: (event: LiveServerMessage) => void; fault: (error: Error) => void }>

/** Resource boundary around the official SDK, not an alternative API client. */
export class GeminiLiveConnection {
  readonly #worker: Worker
  readonly #options: GeminiConnectionOptions
  readonly #ready: Promise<void>
  readonly #resolve: () => void
  readonly #reject: (error: Error) => void
  readonly #timer: ReturnType<typeof setTimeout>
  readonly #abort: () => void
  #closed = false

  private constructor(options: GeminiConnectionOptions) {
    options.signal.throwIfAborted()
    this.#options = options
    let resolve!: () => void
    let reject!: (error: Error) => void
    this.#ready = new Promise<void>((accept, refuse) => { resolve = accept; reject = refuse })
    this.#resolve = resolve
    this.#reject = reject
    this.#worker = new Worker(new URL(`./live-worker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url), {
      // Parent CLI modes such as --input-type and --inspect do not describe a
      // file-backed SDK worker. Node 24 runs both source TS and packaged JS.
      execArgv: [],
      workerData: { key: options.key, model: options.model, config: options.config, ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }) },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    })
    this.#timer = setTimeout(() => this.#fail(new Error("Gemini session setup timed out")), options.timeoutMs)
    this.#abort = () => this.#fail(new Error("Gemini connection cancelled"))
    options.signal.addEventListener("abort", this.#abort, { once: true })
    this.#worker.on("message", (message: { kind: string; event?: LiveServerMessage; message?: string; code?: string }) => {
      if (this.#closed) return
      try {
        if (message.kind === "ready") { clearTimeout(this.#timer); this.#resolve() }
        else if (message.kind === "error") this.#fail(new LiveFault(message.code ?? "gemini_sdk_failed", { cause: new Error(message.message ?? "Gemini SDK failed") }))
        else if (message.kind === "event" && message.event) options.event(message.event)
      } catch (error) { this.#fail(error instanceof Error ? error : new Error(String(error))) }
    })
    this.#worker.on("error", error => this.#fail(error))
    this.#worker.on("exit", () => { if (!this.#closed) this.#fail(new Error("Gemini SDK worker exited")) })
  }

  static async open(options: GeminiConnectionOptions): Promise<GeminiLiveConnection> {
    const connection = new GeminiLiveConnection(options)
    await connection.#ready
    return connection
  }

  input(value: Parameters<Session["sendRealtimeInput"]>[0]): void { this.#send("input", value) }
  content(value: Parameters<Session["sendClientContent"]>[0]): void { this.#send("content", value) }
  tools(value: Parameters<Session["sendToolResponse"]>[0]): void { this.#send("tools", value) }

  #send(method: string, value: unknown): void {
    if (this.#closed) throw new Error("Gemini connection is closed")
    this.#worker.postMessage({ method, value })
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#timer)
    this.#options.signal.removeEventListener("abort", this.#abort)
    this.#reject(new Error("Gemini connection closed"))
    void this.#worker.terminate()
  }

  #fail(error: Error): void {
    if (this.#closed) return
    this.#reject(error)
    this.close()
    this.#options.fault(error)
  }
}
