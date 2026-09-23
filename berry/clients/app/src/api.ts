import { parseJson } from "../../../utils/parse-json.cjs"
import type { StatePage, WireContext, WireConversation, WireFault, WireInputPart, WireMessage, WireScreen, WireJson, NoticesPage, UsagePage, WireRecording, WireSession } from "../../../server/wire.ts"
import type { WireBrowser } from "../../../server/wire.ts"
import { clientEnvironment } from "./client-environment"
import { PreviewCache, type PreviewLoader } from "./preview-cache.ts"
import { DeviceStorage } from "./device-storage"

const previews = new PreviewCache(new DeviceStorage("previews"), Date.now)

export class ApiError extends Error {
  readonly code: string
  constructor(code: string, hint?: string) { super(hint === undefined ? code : `${code} — ${hint}`); this.code = code }
}

export class Api {
  readonly #base: string
  readonly #scope: string
  readonly linkPreview: PreviewLoader = {
    ready: previews.ready,
    peek: url => previews.peek(url),
    read: url => previews.read(url, address => this.#request(`/link-preview?url=${encodeURIComponent(address)}`, undefined, AbortSignal.timeout(15_000))),
  }

  readonly #recording: string | undefined

  /** A scope narrows the feed: a session's line, or a recording's transcript read under the machine's head. */
  constructor(base: string, sessid?: string, recording?: string) {
    this.#base = base.replace(/\/$/, "")
    this.#scope = sessid === undefined ? "" : `?sessid=${encodeURIComponent(sessid)}`
    this.#recording = recording
  }

  events(): string {
    return `${this.#base.replace(/^http/, "ws")}/events`
  }

  browserWire(host: string, client: string): string {
    return `${this.#base.replace(/^http/, "ws")}${host}?client=${encodeURIComponent(client)}`
  }

  browsers(signal?: AbortSignal): Promise<readonly WireBrowser[]> { return this.#request("/browsers", undefined, signal) as Promise<readonly WireBrowser[]> }

  /** Every recording on the machine's line as its manifest stands at the head, the captured and the model's own. */
  recordings(signal?: AbortSignal): Promise<readonly WireRecording[]> { return this.#request("/recordings", undefined, signal) as Promise<readonly WireRecording[]> }

  /** Every session on the machine's line as it stands now, its status and title: what the Berry card lists as open. */
  sessions(signal?: AbortSignal): Promise<readonly WireSession[]> { return this.#request("/sessions", undefined, signal) as Promise<readonly WireSession[]> }

  async browserAction(action: "open" | "close" | "focus", args: unknown): Promise<void> { await this.#request(`/browser/${action}`, args) }

  screens(signal: AbortSignal): Promise<readonly Readonly<{ address: string; title: string }>[]> { return this.#request("/screens", undefined, signal) as Promise<readonly Readonly<{ address: string; title: string }>[]> }
  casts(signal: AbortSignal): Promise<readonly Readonly<{ view: string; title: string }>[]> { return this.#request("/casts", undefined, signal) as Promise<readonly Readonly<{ view: string; title: string }>[]> }

  data(address: string): string {
    return `${this.#base}/data?address=${encodeURIComponent(address)}`
  }

  /** Where a recording's line is heard again: its lane's kept sound over its span, as a WAV. Only a recording's
   * transcript names one. */
  readonly recordingSound = (sound: NonNullable<WireMessage["sound"]>): string | undefined => this.#recording === undefined ? undefined
    : `${this.#base}/recording/sound?id=${encodeURIComponent(this.#recording)}&source=${sound.source}&start=${sound.start}&end=${sound.end}`

  screenData(address: string, frame = false): string {
    return `${this.#base}/screen/${frame ? "frame" : "data"}?address=${encodeURIComponent(address)}`
  }

  screenSite(address: string): string { return `${this.#base}/site/${encodeURIComponent(address)}/` }

  async screenLink(address: string): Promise<string> {
    const screen = await this.screen(address, AbortSignal.timeout(15_000))
    if (screen.kind === "app") return screen.url
    const value = await this.#request(`/screen/link?address=${encodeURIComponent(address)}`, undefined, AbortSignal.timeout(15_000)) as { url: string }
    return new URL(value.url, this.#base).href
  }

  screen(address: string, signal: AbortSignal): Promise<WireScreen> {
    return this.#request(`/screen?address=${encodeURIComponent(address)}`, undefined, signal) as Promise<WireScreen>
  }

  async screenInput(screen: string, report: Readonly<{ event: WireJson; set?: readonly Readonly<{ statePath: string; value: WireJson }>[] }> | Readonly<{ fault: WireJson }>, signal: AbortSignal): Promise<void> {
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
      throw new ApiError(code, fault?.hint)
    }
    return value
  }

  state(): Promise<StatePage> {
    return this.#request(`/state${this.#scope}`) as Promise<StatePage>
  }

  compile(): Promise<WireContext> {
    return this.#request(`/compile${this.#scope}`) as Promise<WireContext>
  }

  /** One page of the session's line: the newest `limit`, the `limit` before a message, or everything since one. */
  conversation(window: Readonly<{ limit?: number; before?: string; since?: string }> = {}): Promise<WireConversation> {
    const query = new URLSearchParams(this.#scope.replace(/^\?/, ""))
    if (this.#recording !== undefined) query.set("id", this.#recording)
    if (window.limit !== undefined) query.set("limit", String(window.limit))
    if (window.before !== undefined) query.set("before", window.before)
    if (window.since !== undefined) query.set("since", window.since)
    const text = query.toString()
    return this.#request(`${this.#recording === undefined ? "/conversation" : "/recording"}${text === "" ? "" : `?${text}`}`) as Promise<WireConversation>
  }

  /** What the machine's generations have cost, and the budget they stand under. */
  usage(): Promise<UsagePage> {
    return this.#request("/usage") as Promise<UsagePage>
  }

  /** Replies after the head this client last saw with the person present. */
  notices(since?: string): Promise<NoticesPage> {
    return this.#request(since === undefined ? "/notices" : `/notices?since=${encodeURIComponent(since)}`) as Promise<NoticesPage>
  }

  /** A typed message carries the clock of the person who typed it, minutes east of UTC and the zone where the
   * runtime names one: the machine's clock is UTC, and it told a person at UTC+3 "the timer is set for 23:08:52 UTC"
   * (phone 2026-09-19). A runtime without Intl's zone sends the offset alone. */
  async send(content: readonly WireInputPart[], inputId: string, generation?: string): Promise<string> {
    let zone: string | undefined
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined } catch { /* the offset stands alone */ }
    const result = await this.#request("/send", { content, inputId, ...(generation === undefined ? {} : { generation }), clock: { offset: -new Date().getTimezoneOffset(), ...(zone === undefined ? {} : { zone }) } }, AbortSignal.timeout(30_000)) as { head: string }
    return result.head
  }

  async resume(): Promise<void> {
    await this.#request("/resume", {}, AbortSignal.timeout(15_000))
  }

  /** The one Stop: no session named is the chat's reply, a session named is that session's work. */
  async interrupt(session?: string): Promise<void> {
    await this.#request("/interrupt", session === undefined ? {} : { session }, AbortSignal.timeout(10_000))
  }

  async reset(generation: string): Promise<StatePage> {
    const state = await this.#request("/reset", { generation }) as StatePage
    await previews.clear()
    return state
  }

  async selectModel(name: string): Promise<void> {
    await this.#request("/model", { name })
  }
}
