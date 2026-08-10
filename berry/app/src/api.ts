/**
 * Client for the berry server (server/http.ts). Types mirror the wire
 * shapes the server emits; the app never invents machine state.
 */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue }

export const isObject = (value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export type BlockView = Readonly<{
  id: string
  type: string
  payload: JsonValue
  provenance: Readonly<{ kind: string; data: JsonValue }>
}>

/** GET /record — the head's first-parent chain plus every block the
 * chain references (landings resolve through `referenced`). */
export type RecordPage = Readonly<{
  head: string
  status: string
  queued: number
  record: readonly BlockView[]
  referenced: Readonly<{ [id: string]: BlockView }>
}>

export type Fault = Readonly<{ code: string; detail?: JsonValue }>

/** GET /activity — the machine's runtime activity register (§10.7): the
 * SSOT the surface mirrors, never derived from event history alone.
 * A `state` notice restates it whole, sans the streaming text — the
 * reader replaces, never merges, so no field can go stale. */
export type ActivityState = Readonly<{
  busy: boolean
  phase: "generating" | "reasoning" | "tool" | "retrying" | "idle"
  reasoningVolume: number
  callBytes: number
  /** §10.13: the runtime fault still governing the head — what a
   * retrying pass climbs from, or model_stalled on a rested head. */
  fault: Fault | null
  retryDelayMs: number | null
}>

export type Activity = ActivityState & Readonly<{ text: string }>

/** GET /events — the observation channel notices (§10.6). */
export type Notice =
  | Readonly<{ kind: "state"; head: string; state: ActivityState }>
  | Readonly<{ kind: "delta"; head: string; text: string }>
  | Readonly<{ kind: "settled"; head: string; tip: string }>
  | Readonly<{ kind: "fault"; head: string; fault: Fault }>

/** POST /blob — what the machine now holds: the byte address, the
 * declared type and the verified size; bytes that decode as a closure
 * bundle carry that reading too (pure detection, nothing lands). */
export type UploadAnswer = Readonly<{
  blob: string
  mediaType: string
  size: number
  closure?: Readonly<{ blocks: number; roots: readonly string[] }>
}>

/** One declared attachment on a send — every field comes from the
 * upload's own answer, the name from the picked file. */
export type SendAttachment = Readonly<{ blob: string; mediaType: string; size: number; name?: string }>

export type SendInput = Readonly<{ text?: string; attachments?: readonly SendAttachment[] }>

/** §14.10: a refusal teaches — surface the fault's own code and mend,
 * never a bare status the user must go hunt. */
const faultText = (body: JsonValue | null, fallback: string): string => {
  const fault = body !== null && isObject(body) && isObject(body["fault"]) ? body["fault"] : undefined
  if (fault === undefined) return fallback
  const code = typeof fault["code"] === "string" ? fault["code"] : fallback
  const detail = isObject(fault["detail"]) ? fault["detail"] : undefined
  const mend =
    typeof detail?.["mend"] === "string" ? detail["mend"] : typeof detail?.["expected"] === "string" ? `expected ${String(detail["expected"])}` : undefined
  return mend === undefined ? code : `${code} · ${mend}`
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const UPLOAD_ATTEMPTS = 3

export class BerryApi {
  constructor(private readonly serverUrl: string) {}

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.serverUrl}${path}`, init)
    if (!response.ok) throw new Error(`${path} -> ${response.status}`)
    return (await response.json()) as T
  }

  record(head: string): Promise<RecordPage> {
    return this.json(`/record?head=${encodeURIComponent(head)}`)
  }

  activity(head: string): Promise<Activity> {
    return this.json(`/activity?head=${encodeURIComponent(head)}`)
  }

  heads(): Promise<Readonly<{ heads: readonly Readonly<{ name: string; status: string; queued: number }>[] }>> {
    return this.json("/heads")
  }

  block(id: string): Promise<BlockView> {
    return this.json(`/block?block=${encodeURIComponent(id)}`)
  }

  /** One send: text, attachments or both — the door composes the message
   * and its descriptors; a refusal surfaces its own teaching. */
  async send(head: string, input: SendInput): Promise<Readonly<{ block: string }>> {
    const response = await fetch(`${this.serverUrl}/send`, { method: "POST", body: JSON.stringify({ head, ...input }) })
    const body = (await response.json().catch(() => null)) as JsonValue | null
    if (!response.ok) throw new Error(faultText(body, `/send -> ${response.status}`))
    if (body === null || !isObject(body) || typeof body["block"] !== "string") throw new Error("/send -> malformed answer")
    return { block: body["block"] }
  }

  /** §12.2: a user act — one JSON part naming the source block. */
  act(head: string, screen: string, event: JsonValue): Promise<Readonly<{ block: string }>> {
    return this.json("/send", { method: "POST", body: JSON.stringify({ head, screen, event }) })
  }

  interrupt(head: string): Promise<Readonly<{ head: string }>> {
    return this.json("/interrupt", { method: "POST", body: JSON.stringify({ head }) })
  }

  /**
   * §5.9/§11.14: attachment bytes land blob-first, unreferenced until a
   * send references them — so the upload is safe to retry: the same
   * bytes answer the same address. A wire failure retries with backoff;
   * a door refusal teaches immediately, because no retry mends it.
   */
  async uploadBlob(bytes: ArrayBuffer, mediaType: string): Promise<UploadAnswer> {
    let lastFailure: Error = new Error("/blob -> unreachable")
    for (let attempt = 0; attempt < UPLOAD_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(600 * 2 ** (attempt - 1))
      let response: Response
      try {
        response = await fetch(`${this.serverUrl}/blob`, { method: "POST", headers: { "content-type": mediaType }, body: bytes })
      } catch (cause) {
        lastFailure = cause instanceof Error ? cause : new Error(String(cause))
        continue
      }
      const body = (await response.json().catch(() => null)) as JsonValue | null
      if (response.ok && body !== null && isObject(body) && typeof body["blob"] === "string") {
        return body as unknown as UploadAnswer
      }
      const message = faultText(body, `/blob -> ${response.status}`)
      if (response.status < 500) throw new Error(message)
      lastFailure = new Error(message)
    }
    throw lastFailure
  }

  /** §10.6: byte egress — a blob descriptor's bytes under its own type. */
  bytesUrl(block: string): string {
    return `${this.serverUrl}/bytes?block=${encodeURIComponent(block)}`
  }

  /** §10.6/§5.6: byte egress — a closure bundle addressed by its roots. */
  closureUrl(roots: readonly string[]): string {
    return `${this.serverUrl}/closure?${roots.map((root) => `root=${encodeURIComponent(root)}`).join("&")}`
  }
}

/**
 * The one live subscription. Web has EventSource; when the platform
 * lacks it the caller falls back to polling — the machine stays the
 * SSOT either way. Returns undefined when unsupported, else the
 * unsubscribe.
 */
export const subscribeNotices = (
  serverUrl: string,
  handlers: Readonly<{ notice: (notice: Notice) => void; state: (online: boolean) => void }>,
): (() => void) | undefined => {
  const Source = (globalThis as { EventSource?: new (url: string) => EventSource }).EventSource
  if (Source === undefined) return undefined
  let stopped = false
  let source: EventSource | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const open = (): void => {
    if (stopped) return
    source = new Source(`${serverUrl}/events`)
    source.onopen = () => handlers.state(true)
    source.onmessage = (message) => {
      try {
        handlers.notice(JSON.parse(String(message.data)) as Notice)
      } catch {
        // a malformed line loses a notice, never the surface
      }
    }
    source.onerror = () => {
      handlers.state(false)
      source?.close()
      retry = setTimeout(open, 1500)
    }
  }
  open()
  return () => {
    stopped = true
    if (retry !== undefined) clearTimeout(retry)
    source?.close()
  }
}
