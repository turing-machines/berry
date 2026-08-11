/**
 * Client for the berry server (server/http.ts). The wire shapes come
 * from the one contract module (server/wire.ts) — type-only, erased at
 * bundle time; the app never invents machine state and holds no mirror.
 */
import type { Activity, BlockEnvelopeView, HeadsPage, JsonValue, Notice, RecordPage, SendInput, StorePage, UploadAnswer } from "../../server/wire"
export type { Activity, ActivityState, BlockEnvelopeView, BlockView, Fault, HeadEntry, HeadsPage, JsonValue, Notice, RecordPage, SendAttachment, SendInput, StoreEntryView, StorePage, UploadAnswer } from "../../server/wire"

export const isObject = (value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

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

  /** GET /heads — every head the machine holds, in canonical name order. */
  heads(): Promise<HeadsPage> {
    return this.json("/heads")
  }

  /** §8.4: the head's folded StoreView — the machine's ONE fold served
   * whole, so the glass never re-folds the chain. */
  store(head: string): Promise<StorePage> {
    return this.json(`/store?head=${encodeURIComponent(head)}`)
  }

  /** GET /block — one stored envelope, parents included. */
  block(id: string): Promise<BlockEnvelopeView> {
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

  interrupt(head: string): Promise<Readonly<{ head: string }>> {
    return this.json("/interrupt", { method: "POST", body: JSON.stringify({ head }) })
  }

  /** §12.2: a screen act — the page's report (or the frame's report of
   * the page's death) lands as one user message on the head whose
   * surface shows the screen; the door scrubs and refuses whole, and a
   * refusal surfaces its own teaching. */
  async act(head: string, screen: string, report: Readonly<{ event: JsonValue }> | Readonly<{ fault: JsonValue }>): Promise<void> {
    const response = await fetch(`${this.serverUrl}/send`, { method: "POST", body: JSON.stringify({ head, screen, ...report }) })
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as JsonValue | null
      throw new Error(faultText(body, `/send -> ${response.status}`))
    }
  }

  /** §10.8: the surface's own statement of what it is and can render —
   * a runtime register the machine forgets on restart, so the surface
   * re-announces whenever its connection stands. */
  async announce(surface: string, statement: string): Promise<void> {
    await fetch(`${this.serverUrl}/surface`, { method: "POST", body: JSON.stringify({ surface, statement }) })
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

  /** §12: the frame door — the same html projected for a live frame,
   * the report prelude riding injected; /bytes stays verbatim. */
  screenUrl(block: string): string {
    return `${this.serverUrl}/screen?block=${encodeURIComponent(block)}`
  }

  /** §11.10: a tree manifest as one origin — relative paths inside a
   * page resolve against the manifest id. */
  treeUrl(manifest: string, path: string): string {
    return `${this.serverUrl}/tree/${encodeURIComponent(manifest)}/${path}`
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
