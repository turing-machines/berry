import { parseJson } from "../utils/parse-json.cjs"
import type { StatePage, TracePage, WireContext, WireFault } from "../server/wire.ts"

export class MachineClient {
  readonly #base: string

  constructor(base: string) {
    this.#base = base.replace(/\/$/, "")
  }

  async state(): Promise<StatePage> {
    return await this.#json(await fetch(`${this.#base}/state`)) as StatePage
  }

  async trace(): Promise<TracePage> {
    return await this.#json(await fetch(`${this.#base}/trace`)) as TracePage
  }

  async send(text: string): Promise<string> {
    const value = await this.#json(await fetch(`${this.#base}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text }] }) })) as { head: string }
    return value.head
  }

  async compile(): Promise<WireContext> {
    return await this.#json(await fetch(`${this.#base}/compile`)) as WireContext
  }

  async settle(timeoutMs = 600_000): Promise<StatePage> {
    const limit = Date.now() + timeoutMs
    for (;;) {
      const page = await this.state()
      if (!page.busy) return page
      if (Date.now() >= limit) throw new Error(`machine did not settle within ${timeoutMs}ms`)
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  async interrupt(): Promise<void> {
    await this.#json(await fetch(`${this.#base}/interrupt`, { method: "POST", body: "{}" }))
  }

  async #json(response: Response): Promise<unknown> {
    const value = parseJson(await response.text())
    if (!response.ok) {
      const fault = (value as WireFault).fault
      throw new Error(fault?.hint === undefined ? fault?.code ?? `HTTP ${response.status}` : `${fault.code}: ${fault.hint}`)
    }
    return value
  }
}
