import { parseJson } from "../../../utils/parse-json.cjs"
import type { StatePage, WireContext, WireFault, WireInputPart } from "../../../server/wire.ts"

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
    const value = parseJson(await response.text())
    if (!response.ok) {
      const fault = (value as WireFault).fault
      const code = fault?.code ?? `http_${response.status}`
      throw new Error(fault?.hint === undefined ? code : `${code} — ${fault.hint}`)
    }
    return value
  }

  state(): Promise<StatePage> {
    return this.#request("/state") as Promise<StatePage>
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

  async selectModel(name: string): Promise<void> {
    await this.#request("/model", { name })
  }
}
