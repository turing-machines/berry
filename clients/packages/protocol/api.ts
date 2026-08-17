/**
 * Client for the berry server (server/http.ts). The wire shapes come
 * from the one contract module (server/wire.ts) — type-only, erased at
 * bundle time; the app never invents machine state and holds no mirror.
 */
import type { Activity, AnnounceInput, BlockEnvelopeView, CloseAnswer, ClosureMeasure, GraphPage, HeadsPage, InterruptAnswer, JsonValue, ModelSelectAnswer, ModelSelectInput, ModelsPage, ProcessesPage, RecordPage, RunAnswer, RunInput, SendInput, StandingPage, StorePage, UploadAnswer } from "../../../server/wire"
import { isObject } from "../../../server/wire"
import { sharedRead } from "./shared-read"
export type { Activity, ActivityState, BlockEnvelopeView, BlockView, ClosureMeasure, Fault, GraphBlockView, GraphPage, HeadEntry, HeadsPage, JsonValue, ModelCardView, ModelEntryView, ModelSelectAnswer, ModelsPage, Notice, RecordPage, SendAttachment, SendInput, StandingPage, StandingRole, StoreEntryView, StorePage, UploadAnswer } from "../../../server/wire"
export { isObject } from "../../../server/wire"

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
  private readonly serverUrl: string

  constructor(serverUrl: string) {
    this.serverUrl = serverUrl
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const address = `${this.serverUrl}${path}`
    const method = init?.method?.toUpperCase() ?? "GET"
    if (method !== "GET") return this.readJson<T>(address, path, init)
    return sharedRead(address, () => this.readJson<T>(address, path, init))
  }

  private async readJson<T>(address: string, path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(address, init)
    if (!response.ok) {
      // §14.10: ONE refusal reader for every verb — a refusal carries
      // the door's own code and mend; a bare "path -> status" once
      // taught GET callers nothing while every POST already spoke.
      const body = (await response.json().catch(() => null)) as JsonValue | null
      throw new Error(faultText(body, `${path} -> ${response.status}`))
    }
    return (await response.json()) as T
  }

  record(head: string): Promise<RecordPage> {
    return this.json(`/record?head=${encodeURIComponent(head)}`)
  }

  activity(head: string): Promise<Activity> {
    return this.json(`/activity?head=${encodeURIComponent(head)}`)
  }

  /** GET /processes — the head's live registry; a published view rides
   * beside its process (§11.17), for exactly the process's lifetime. */
  processes(head: string): Promise<ProcessesPage> {
    return this.json(`/processes?head=${encodeURIComponent(head)}`)
  }

  /** GET /heads — every head the machine holds, in canonical name order. */
  heads(): Promise<HeadsPage> {
    return this.json("/heads")
  }

  /** §10.22: the machine's model catalog — the union the mounted
   * adapters curate; the picker's one source. */
  models(): Promise<ModelsPage> {
    return this.json("/models")
  }

  /** §10.22: select the standing head's model — the door writes
   * `model/config` through the machine's one store mechanism and
   * fence; `config: null` clears back to the default. The next pass
   * rides the selection; a refusal surfaces its own teaching. */
  async setModel(head: string, config: JsonValue | null): Promise<ModelSelectAnswer> {
    const input: ModelSelectInput = { head, config }
    const response = await fetch(`${this.serverUrl}/model`, { method: "POST", body: JSON.stringify(input) })
    const body = (await response.json().catch(() => null)) as JsonValue | null
    if (!response.ok) throw new Error(faultText(body, `/model -> ${response.status}`))
    return body as unknown as ModelSelectAnswer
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

  /** §8.4: the block's standing roles across heads — which keys name it
   * and which standing tools it bodies; the exporter's root-choosing
   * fact (the descriptor above a body is the whole tool, §5.6). */
  standing(id: string): Promise<StandingPage> {
    return this.json(`/standing?block=${encodeURIComponent(id)}`)
  }

  /** §10.6: the record surface — the whole graph newest first, paged
   * by the stable commit index. */
  graph(before?: number, limit?: number): Promise<GraphPage> {
    const params = [...(before === undefined ? [] : [`before=${before}`]), ...(limit === undefined ? [] : [`limit=${limit}`])].join("&")
    return this.json(`/graph${params === "" ? "" : `?${params}`}`)
  }

  /** One send: text, attachments or both — the door composes the message
   * and its descriptors; a refusal surfaces its own teaching. */
  async send(head: string, input: SendInput): Promise<Readonly<{ block: string }>> {
    const ask: SendInput = { ...input, head }
    const response = await fetch(`${this.serverUrl}/send`, { method: "POST", body: JSON.stringify(ask) })
    const body = (await response.json().catch(() => null)) as JsonValue | null
    if (!response.ok) throw new Error(faultText(body, `/send -> ${response.status}`))
    if (body === null || !isObject(body) || typeof body["block"] !== "string") throw new Error("/send -> malformed answer")
    return { block: body["block"] }
  }

  /** The run gesture from the door (docs/LIVE.md): deterministically
   * birth a sub-agent head — same branch machinery as sys_run, no
   * model pass; the closure will deliver to the spawner. */
  async run(spawner: string, input: Omit<RunInput, "head">): Promise<RunAnswer> {
    const ask: RunInput = { head: spawner, ...input }
    const response = await fetch(`${this.serverUrl}/run`, { method: "POST", body: JSON.stringify(ask) })
    const body = (await response.json().catch(() => null)) as JsonValue | null
    if (!response.ok) throw new Error(faultText(body, `/run -> ${response.status}`))
    if (body === null || !isObject(body) || typeof body["head"] !== "string") throw new Error("/run -> malformed answer")
    return { head: body["head"] }
  }

  /** The close gesture from the door (docs/LIVE.md): deterministic —
   * the one close mechanism, the closure delivering to the spawner. */
  close(head: string): Promise<CloseAnswer> {
    return this.json("/close", { method: "POST", body: JSON.stringify({ head }) })
  }

  interrupt(head: string): Promise<InterruptAnswer> {
    return this.json("/interrupt", { method: "POST", body: JSON.stringify({ head }) })
  }

  /** §12.2: a page act — the page's report (or the frame's report of
   * the page's death) lands as one user message on the head whose
   * pane shows the page; the door scrubs and refuses whole, and a
   * refusal surfaces its own teaching. */
  async act(head: string, page: string, report: Readonly<{ event: JsonValue }> | Readonly<{ fault: JsonValue }>): Promise<void> {
    const response = await fetch(`${this.serverUrl}/send`, { method: "POST", body: JSON.stringify({ head, page, ...report }) })
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as JsonValue | null
      throw new Error(faultText(body, `/send -> ${response.status}`))
    }
  }

  /** §10.8: the client's ANNOUNCEMENT of what it is and can render —
   * a runtime register the machine forgets on restart, so the client
   * re-announces whenever its connection stands. */
  async announce(client: string, statement: string): Promise<void> {
    const ask: AnnounceInput = { client, statement }
    const response = await fetch(`${this.serverUrl}/announce`, { method: "POST", body: JSON.stringify(ask) })
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as JsonValue | null
      throw new Error(faultText(body, `/announce -> ${response.status}`))
    }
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

  /** §12.2: the frame door — ONE address opens any presentable block:
   * html projects with the prelude riding, a manifest redirects to its
   * tree origin, and the door itself decides the road. */
  pageUrl(block: string): string {
    return `${this.serverUrl}/page?block=${encodeURIComponent(block)}`
  }

  /** §12.2: the door's SOURCE face — the page's text (a blob's bytes,
   * a message's words) for the Raw gesture; the same one decider, so
   * the glass never hardwires a source to byte egress. */
  pageSourceUrl(block: string): string {
    return `${this.serverUrl}/page?block=${encodeURIComponent(block)}&face=source`
  }

  /** §10.6/§5.6: byte egress — a closure bundle addressed by its roots. */
  closureUrl(roots: readonly string[]): string {
    return `${this.serverUrl}/closure?${roots.map((root) => `root=${encodeURIComponent(root)}`).join("&")}`
  }

  /** §10.6: the export's gauge — what the bundle for these roots would
   * weigh, stated before any byte leaves. The glass shows the measure
   * first; the download is the second gesture. */
  closureMeasure(roots: readonly string[]): Promise<ClosureMeasure> {
    return this.json(`/closure?${roots.map((root) => `root=${encodeURIComponent(root)}`).join("&")}&measure`)
  }
}
