import { SCREEN_REPORT_BYTES, type WireJson } from "../../../server/wire.ts"
import type { Api } from "./api.ts"

/** One mounted screen owns cancellation, report admission and its fault budget. */
export class ScreenSession {
  readonly #api: Api
  readonly #address: string
  readonly #controller = new AbortController()
  readonly #faults = new Set<string>()
  #pending = false

  constructor(api: Api, address: string) {
    this.#api = api
    this.#address = address
  }

  get signal(): AbortSignal { return this.#controller.signal }

  async report(data: unknown): Promise<void> {
    if (this.signal.aborted) return
    if (typeof data !== "object" || data === null || Object.keys(data).length !== 1 || (!("event" in data) && !("fault" in data))) return
    const json = JSON.stringify({ screen: this.#address, ...data })
    if (new TextEncoder().encode(json).length > SCREEN_REPORT_BYTES) throw new Error("Screen report is too large")
    if (this.#pending) throw new Error("A screen report is still being processed")
    if ("fault" in data) {
      if (this.#faults.size >= 8 || this.#faults.has(json)) return
      this.#faults.add(json)
    }
    this.#pending = true
    try {
      await this.#api.screenInput(this.#address, data as Readonly<{ event: WireJson }> | Readonly<{ fault: WireJson }>, AbortSignal.any([this.signal, AbortSignal.timeout(300_000)]))
    } finally { this.#pending = false }
  }

  dispose(): void { this.#controller.abort() }
}
