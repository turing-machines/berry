import { parseJson } from "../../../utils/parse-json.cjs"
import type { StatePage, WireContext, WireConversation, WireFault, WireInputPart, WireScreen, WireJson, WireLinkPreview } from "../../../server/wire.ts"
import type { WireBrowser } from "../../../server/wire.ts"
import { clientEnvironment } from "./client-environment"

export class Api {
  readonly #base: string
  readonly #scope: string
  readonly #previews = new Map<string, { expires: number; value: Promise<WireLinkPreview | null> }>()

  linkPreview = (url: string): Promise<WireLinkPreview | null> => {
    const held = this.#previews.get(url)
    if (held && held.expires > Date.now()) return held.value
    const value = this.#request(`/link-preview?url=${encodeURIComponent(url)}`, undefined, AbortSignal.timeout(10_000)).then(value => value as WireLinkPreview | null).catch(() => null).then(result => {
      if (!result && this.#previews.get(url)?.value === value) this.#previews.delete(url)
      return result
    })
    this.#previews.delete(url)
    while (this.#previews.size >= 32) this.#previews.delete(this.#previews.keys().next().value!)
    this.#previews.set(url, { value, expires: Date.now() + 10 * 60_000 })
    return value
  }

  constructor(base: string, sessid?: string) {
    this.#base = base.replace(/\/$/, "")
    this.#scope = sessid === undefined ? "" : `?sessid=${encodeURIComponent(sessid)}`
  }

  events(): string {
    return `${this.#base.replace(/^http/, "ws")}/events`
  }

  browserWire(host: string, client: string): string {
    return `${this.#base.replace(/^http/, "ws")}${host}?client=${encodeURIComponent(client)}`
  }

  browsers(signal?: AbortSignal): Promise<readonly WireBrowser[]> { return this.#request("/browsers", undefined, signal) as Promise<readonly WireBrowser[]> }

  async browserAction(action: "open" | "close" | "focus", args: unknown): Promise<void> { await this.#request(`/browser/${action}`, args) }

  screens(signal: AbortSignal): Promise<readonly Readonly<{ address: string; title: string }>[]> { return this.#request("/screens", undefined, signal) as Promise<readonly Readonly<{ address: string; title: string }>[]> }
  casts(signal: AbortSignal): Promise<readonly Readonly<{ view: string; title: string }>[]> { return this.#request("/casts", undefined, signal) as Promise<readonly Readonly<{ view: string; title: string }>[]> }

  data(address: string): string {
    return `${this.#base}/data?address=${encodeURIComponent(address)}`
  }

  screenData(address: string, frame = false): string {
    return `${this.#base}/screen/${frame ? "frame" : "data"}?address=${encodeURIComponent(address)}`
  }

  screenSite(address: string): string { return `${this.#base}/site/${encodeURIComponent(address)}/` }

  screen(address: string, signal: AbortSignal): Promise<WireScreen> {
    return this.#request(`/screen?address=${encodeURIComponent(address)}`, undefined, signal) as Promise<WireScreen>
  }

  async screenInput(screen: string, report: Readonly<{ event: WireJson }> | Readonly<{ fault: WireJson }>, signal: AbortSignal): Promise<void> {
    await this.#request("/screen/input", { screen, ...report }, signal)
  }

  async #request(path: string, body?: unknown, cancellation?: AbortSignal): Promise<unknown> {
    const signal = cancellation ?? AbortSignal.timeout(300_000)
    const response = await clientEnvironment.request(`${this.#base}${path}`, { credentials: "same-origin", ...(body === undefined
      ? { cache: "no-store" }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), signal } as RequestInit)
    const value = parseJson(await response.text())
    if (!response.ok) {
      const fault = (value as WireFault).fault
      const code = fault?.code ?? `http_${response.status}`
      throw new Error(fault?.hint === undefined ? code : `${code} — ${fault.hint}`)
    }
    return value
  }

  state(): Promise<StatePage> {
    return this.#request(`/state${this.#scope}`) as Promise<StatePage>
  }

  compile(): Promise<WireContext> {
    return this.#request(`/compile${this.#scope}`) as Promise<WireContext>
  }

  conversation(): Promise<WireConversation> {
    return this.#request(`/conversation${this.#scope}`) as Promise<WireConversation>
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

  reset(generation: string): Promise<StatePage> {
    this.#previews.clear()
    return this.#request("/reset", { generation }) as Promise<StatePage>
  }

  async selectModel(name: string): Promise<void> {
    await this.#request("/model", { name })
  }
}
