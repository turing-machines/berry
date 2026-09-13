import { parseJson } from "../utils/parse-json.cjs"
import type { StatePage, TracePage, WireContext, WireFault } from "../server/wire.ts"

export class MachineClient {
  readonly #base: string
  readonly #headers: Readonly<Record<string, string>>

  constructor(base: string, headers: Readonly<Record<string, string>> = {}) {
    this.#base = base.replace(/\/$/, "")
    this.#headers = headers
  }

  async state(): Promise<StatePage> {
    return await this.inspect("/state") as StatePage
  }

  async trace(): Promise<TracePage> {
    return await this.inspect("/trace") as TracePage
  }

  async send(text: string): Promise<string> {
    const headers = new Headers(this.#headers)
    headers.set("content-type", "application/json")
    const value = await this.#json(await fetch(`${this.#base}/send`, { method: "POST", headers, body: JSON.stringify({ content: [{ kind: "text", text }] }) })) as { head: string }
    return value.head
  }

  async compile(): Promise<WireContext> {
    return await this.inspect("/compile") as WireContext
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
    await this.#json(await fetch(`${this.#base}/interrupt`, { method: "POST", headers: this.#headers, body: "{}" }))
  }

  /** Read existing public projections with the caller's authority and bounded transport. */
  async inspect(path: string): Promise<unknown> {
    if (!/^\/(state|trace|compile|browsers|memory\?address=[a-f0-9]{64})$/.test(path)) throw new Error("Unknown diagnostic projection")
    const response = await fetch(`${this.#base}${path}`, { headers: this.#headers, redirect: "error", signal: AbortSignal.timeout(30_000) })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Diagnostic ${path.split("?")[0]}: HTTP ${response.status}`) }
    let bytes = 0
    const chunks: Uint8Array[] = []
    for await (const chunk of response.body!) {
      bytes += chunk.length
      if (bytes > 32 * 1024 * 1024) throw new Error("Diagnostic response exceeds 32 MiB")
      chunks.push(chunk)
    }
    return parseJson(Buffer.concat(chunks).toString("utf8"))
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
