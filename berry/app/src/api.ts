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

  send(head: string, text: string): Promise<Readonly<{ block: string }>> {
    return this.json("/send", { method: "POST", body: JSON.stringify({ head, text }) })
  }

  /** §12.2: a user act — one JSON part naming the source block. */
  act(head: string, screen: string, event: JsonValue): Promise<Readonly<{ block: string }>> {
    return this.json("/send", { method: "POST", body: JSON.stringify({ head, screen, event }) })
  }

  interrupt(head: string): Promise<Readonly<{ head: string }>> {
    return this.json("/interrupt", { method: "POST", body: JSON.stringify({ head }) })
  }

  /** §10.6: byte egress — a blob descriptor's bytes under its own type. */
  bytesUrl(block: string): string {
    return `${this.serverUrl}/bytes?block=${encodeURIComponent(block)}`
  }

  /** §10.6/§5.6: byte egress — a closure bundle addressed by its root. */
  closureUrl(root: string): string {
    return `${this.serverUrl}/closure?root=${encodeURIComponent(root)}`
  }

  /** §5.6/§7.1: bundle ingress aimed at the head this surface fronts —
   * the content lands inert and the arrival lands as evidence: a
   * notice naming the roots enqueues on the head, so the machine
   * itself sees what arrived. A refusal surfaces its fault code,
   * never a bare status. */
  async installBundle(bytes: ArrayBuffer, head: string): Promise<Readonly<{ roots: readonly string[]; delivered: boolean }>> {
    const response = await fetch(`${this.serverUrl}/closure?head=${encodeURIComponent(head)}`, { method: "POST", body: bytes })
    const body = (await response.json()) as JsonValue
    if (!response.ok) {
      // §14.6: a refusal teaches — the notice carries the fault's own
      // attribution and mend, never a bare code the user must go hunt.
      const fault = isObject(body) && isObject(body["fault"]) ? body["fault"] : undefined
      const code = typeof fault?.["code"] === "string" ? fault["code"] : `/closure -> ${response.status}`
      const detail = isObject(fault?.["detail"]) ? fault["detail"] : undefined
      const bits = [
        typeof detail?.["block"] === "string" ? `block ${detail["block"].slice(0, 20)}…` : undefined,
        typeof detail?.["mend"] === "string" ? detail["mend"] : typeof detail?.["expected"] === "string" ? `expected ${detail["expected"]}` : undefined,
      ].filter((bit): bit is string => bit !== undefined)
      throw new Error([code, ...bits].join(" · "))
    }
    if (!isObject(body) || !Array.isArray(body["roots"])) throw new Error("/closure -> malformed answer")
    return { roots: body["roots"].map((root) => String(root)), delivered: isObject(body["delivered"]) }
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
