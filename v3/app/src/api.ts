/**
 * Client for the berry v3 server (server/http.ts). Types mirror the wire
 * shapes the server emits; the app never invents machine state.
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export type Info = Readonly<{ root: string; model: string }>

export type BlockView = Readonly<{
  id: string
  type: string
  payload: JsonValue
  /** Production path: "llm", "adapter", "machine" or "process". */
  provenance: Readonly<{ kind: string; data: JsonValue }>
}>

export type HeadView = Readonly<{
  name: string
  tip: string
  epoch: number
  status: "open" | "closed"
  inputQueue: readonly string[]
}>

/** The machine's runtime activity register for one Head — the SSOT the
 * surface mirrors; it never derives busy-ness from event history alone. */
export type HeadActivity = Readonly<{
  busy: boolean
  phase?: "generating" | "thinking" | "tool"
  tool?: string
  /** Accumulated text of the pass streaming right now — the preview a
   * reloaded surface re-seeds its transient from. */
  streamed?: string
  /** Characters of reasoning this pass has produced. Never words on the
   * screen — the one number that tells thinking from hanging. */
  thought?: number
  /** Characters produced: words plus the bytes of a call being written. */
  produced?: number
}>

/** One Head in the compositor's list: what it is, what it is doing, and
 * the screen it wears if one is pinned. */
export type HeadEntry = Readonly<{
  name: string
  tip: string
  status: string
  queued: number
  activity: HeadActivity
  face?: string
}>

export type HeadPage = Readonly<{
  head: HeadView
  /** The screen this Head is PINNED to (`screen/<head>`), when one is set:
   * re-pointing that ref is how a Head changes its face. */
  face?: string
  activity: HeadActivity
  trajectory: readonly BlockView[]
  linked: Readonly<{ [id: string]: BlockView }>
}>

/** One draft attachment on the wire: base64 bytes plus descriptor facts. */
export type ComposeFile = Readonly<{ data: string; mediaType: string; label: string }>

/** Transient observation events (machine/types.ts MachineEvent). */
export type MachineEvent =
  | Readonly<{
      kind: "status"
      head: string
      status: "generating" | "thinking" | "tool" | "idle"
      tool?: string
      /** Characters of reasoning so far: a number that keeps moving is a
       * pass that is alive, and one that stops is not. */
      thought?: number
      /** Characters produced: words, and the bytes of a call being
       * written — the only sign of life while a model writes a file. */
      produced?: number
    }>
  | Readonly<{ kind: "text"; head: string; delta: string }>
  | Readonly<{ kind: "committed"; head: string; tip: string }>
  | Readonly<{ kind: "fault"; head?: string; fault: Readonly<{ code: string; detail?: JsonValue }> }>

const asError = (cause: unknown): Error => (cause instanceof Error ? cause : new Error(String(cause)))

export class BerryApi {
  private readonly base: string

  constructor(base: string) {
    this.base = base
  }

  private async request(path: string, init?: RequestInit): Promise<JsonValue> {
    const response = await fetch(`${this.base}${path}`, init)
    const body = (await response.json()) as JsonValue
    if (!response.ok) {
      const detail = isObject(body) && body["error"] !== undefined ? JSON.stringify(body["error"]) : response.statusText
      throw new Error(`${path}: ${detail}`)
    }
    return body
  }

  async info(signal?: AbortSignal): Promise<Info> {
    const body = await this.request("/info", signal === undefined ? undefined : { signal })
    if (!isObject(body) || typeof body["root"] !== "string" || typeof body["model"] !== "string") {
      throw new Error("/info: unexpected shape")
    }
    return { root: body["root"], model: body["model"] }
  }

  /** Every Head this machine holds, as the compositor lists them. */
  async heads(signal?: AbortSignal): Promise<readonly HeadEntry[]> {
    const body = await this.request("/heads", signal === undefined ? undefined : { signal })
    return Array.isArray(body) ? (body as unknown as readonly HeadEntry[]) : []
  }

  async headPage(name: string, signal?: AbortSignal): Promise<HeadPage> {
    const body = await this.request(`/heads/${encodeURIComponent(name)}`, signal === undefined ? undefined : { signal })
    if (!isObject(body) || !isObject(body["head"]) || !Array.isArray(body["trajectory"])) {
      throw new Error(`/heads/${name}: unexpected shape`)
    }
    return body as unknown as HeadPage
  }

  /** Returns the enqueued BlockId. */
  async submit(name: string, text: string, urgent = false): Promise<string> {
    const body = await this.request(`/heads/${encodeURIComponent(name)}/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(urgent ? { text, urgent: true } : { text }),
    })
    return isObject(body) && typeof body["enqueued"] === "string" ? body["enqueued"] : ""
  }

  async interrupt(name: string): Promise<void> {
    await this.request(`/heads/${encodeURIComponent(name)}/interrupt`, { method: "POST" })
  }

  /** What this surface is and what it can draw. Runtime only: the machine
   * forgets it on restart, so this is sent on every connect. */
  async announce(name: string, statement: string): Promise<void> {
    await this.request("/surfaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, statement }),
    })
  }

  /** A user act on a rendered screen: the block the surface rendered plus
   * the act's own JSON. Returns the enqueued BlockId. */
  /** What this surface could not draw, sent to the block's author (§7):
   * the same door the act takes, because both are this surface speaking
   * about one screen — and the author is the one who cannot see it. */
  async report(name: string, screen: string, fault: JsonValue): Promise<string> {
    const body = await this.request(`/heads/${encodeURIComponent(name)}/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ screen, fault }),
    })
    return isObject(body) && typeof body["enqueued"] === "string" ? body["enqueued"] : ""
  }

  async event(name: string, screen: string, event: JsonValue): Promise<string> {
    const body = await this.request(`/heads/${encodeURIComponent(name)}/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ screen, event }),
    })
    return isObject(body) && typeof body["enqueued"] === "string" ? body["enqueued"] : ""
  }

  /** One submission = one user message: optional text plus base64 files,
   * landing together. Returns the enqueued message BlockId. */
  async compose(name: string, text: string, files: readonly ComposeFile[]): Promise<string> {
    const body = await this.request(`/heads/${encodeURIComponent(name)}/compose`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, files: files as unknown as JsonValue }),
    })
    return isObject(body) && typeof body["enqueued"] === "string" ? body["enqueued"] : ""
  }

  /**
   * Subscribe to the SSE stream. Resolves when the stream closes, throws when
   * the transport fails or does not support streaming (native fetch) — the
   * caller falls back to polling.
   */
  async events(onEvent: (event: MachineEvent) => void, signal: AbortSignal): Promise<void> {
    const response = await fetch(`${this.base}/events`, {
      signal,
      headers: { accept: "text/event-stream" },
    })
    if (!response.ok) throw new Error(`/events: ${response.status}`)
    const body = response.body
    if (body === null || typeof body.getReader !== "function") {
      throw new Error("/events: streaming unsupported on this platform")
    }
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        for (let cut = buffer.indexOf("\n\n"); cut !== -1; cut = buffer.indexOf("\n\n")) {
          const frame = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 2)
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data: ")) continue
            try {
              onEvent(JSON.parse(line.slice(6)) as MachineEvent)
            } catch {
              // A malformed frame never kills the stream.
            }
          }
        }
      }
    } catch (cause) {
      throw asError(cause)
    } finally {
      reader.releaseLock()
    }
  }
}
