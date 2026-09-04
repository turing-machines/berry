import type { TracePage, WireContext, WireFault, WireInputPart } from "../../../server/wire.ts"

export class Api {
  readonly #base: string

  constructor(base: string) {
    this.#base = base.replace(/\/$/, "")
  }

  events(): string {
    return `${this.#base.replace(/^http/, "ws")}/events`
  }

  data(address: string): string {
    return `${this.#base}/data?address=${encodeURIComponent(address)}`
  }

  async #request(path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${this.#base}${path}`, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    const value = await response.json() as unknown
    if (!response.ok) {
      const fault = (value as WireFault).fault
      const code = fault?.code ?? `http_${response.status}`
      throw new Error(fault?.hint === undefined ? code : `${code} — ${fault.hint}`)
    }
    return value
  }

  trace(): Promise<TracePage> {
    return this.#request("/trace") as Promise<TracePage>
  }

  compile(): Promise<WireContext> {
    return this.#request("/compile") as Promise<WireContext>
  }

  async send(content: readonly WireInputPart[]): Promise<void> {
    await this.#request("/send", { content })
  }

  async resume(): Promise<void> {
    await this.#request("/resume", {})
  }

  async interrupt(): Promise<void> {
    await this.#request("/interrupt", {})
  }
}
