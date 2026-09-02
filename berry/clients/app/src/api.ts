import type { BlobReceipt, LineagePage, SightPage, TracePage, WireFault, WireMemoryEntry } from "../../../server/wire.ts"

/** The client's side of the endpoint: plain JSON over fetch; every non-2xx is
 * the one fault envelope, rethrown as a Fault the UI can state with. */

export type Fault = Readonly<{ code: string; hint?: string }>

/** A payload reference as the client carries it: its immutable descriptor
 * address and the name it wore. */
export type MediaRef = Readonly<{ block: string; name?: string }>

export class FaultError extends Error {
  readonly fault: Fault
  constructor(fault: Fault) {
    super(fault.hint === undefined ? fault.code : `${fault.code} — ${fault.hint}`)
    this.fault = fault
  }
}

export class Api {
  readonly base: string

  constructor(base: string) {
    this.base = base.replace(/\/$/, "")
  }

  eventsUrl(): string {
    return `${this.base.replace(/^http/, "ws")}/events`
  }

  /** The stream endpoint: the pass in flight as server-sent events. */
  streamUrl(): string {
    return `${this.base}/stream`
  }

  /** the pane relay's HOST side — the desktop shell binds its browser
   * guest to this wire; same origin gate as /events */
  paneHostUrl(process: string): string {
    return `${this.base.replace(/^http/, "ws")}/attach/host/${encodeURIComponent(process)}`
  }

  /** A descriptor address names pinned bytes, so the browser may cache them forever. */
  payloadUrl = (ref: string): string => `${this.base}/blob?descriptor=${encodeURIComponent(ref)}`

  /** One Tree root exports its complete graph closure, not a host directory. */
  bundleUrl = (root: string): string => `${this.base}/bundle?root=${encodeURIComponent(root)}`

  /** The view door: the executable face of a Payload page or a Tree site. */
  viewUrl = (address: string, path?: string): string => `${this.base}/view/${encodeURIComponent(address)}${path === undefined ? "" : `/${path.split("/").map(encodeURIComponent).join("/")}`}`

  /** One live process route through Berry's server; the upstream stays in the session registry. */
  processRouteUrl = (process: string): string => `${this.base}/route/${encodeURIComponent(process)}/`

  /** The envelope law, stated once: every non-2xx body is
   * { fault: { code, hint? } } — rethrown as a FaultError. */
  async #unwrap(res: Response): Promise<unknown> {
    const held = (await res.json()) as unknown
    if (!res.ok) throw new FaultError((held as WireFault).fault ?? { code: `http_${res.status}` })
    return held
  }

  async #call(path: string, body?: unknown): Promise<unknown> {
    return this.#unwrap(await fetch(`${this.base}${path}`, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", body: JSON.stringify(body) }))
  }

  trace(): Promise<TracePage> {
    return this.#call("/trace") as Promise<TracePage>
  }

  /** THE SIGHT: what a context sees when it next runs — the compiler's
   * own answer (§12.3). Bare for the current context, by process record
   * address for a saved process context. */
  sight(process?: string): Promise<SightPage> {
    return this.#call(process === undefined ? "/compile" : `/compile?process=${encodeURIComponent(process)}`) as Promise<SightPage>
  }

  /** One immutable memory entry by its canonical address. */
  memory(address: string): Promise<WireMemoryEntry> {
    return this.#call(`/memory?address=${encodeURIComponent(address)}`) as Promise<WireMemoryEntry>
  }

  /** One page of the primary lineage, newest first — the memory spine. */
  lineage(from: string, count: number): Promise<LineagePage> {
    return this.#call(`/lineage?from=${encodeURIComponent(from)}&count=${count}`) as Promise<LineagePage>
  }

  /** The blob endpoint's write side: the browser streams the file's body —
   * the blob store streams, a video never stands whole in this process. The
   * media type is the sender's stated value (the composer names it). */
  async upload(payload: Blob | ArrayBuffer, mediaType: string): Promise<BlobReceipt> {
    const res = await fetch(`${this.base}/blob`, { method: "POST", headers: { "content-type": mediaType }, body: payload })
    return (await this.#unwrap(res)) as BlobReceipt
  }

  async send(text: string, attachments?: readonly MediaRef[]): Promise<void> {
    await this.#call("/send", {
      ...(text === "" ? {} : { text }),
      ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
    })
  }

  /** THE VIEW ACT: a control's report returning through the one door —
   * `view` names the control ({source output, fence slot}), and exactly
   * one of `event` and `fault` carries the content. */
  async act(view: Readonly<{ source: string; slot: number }>, report: Readonly<{ event: unknown }> | Readonly<{ fault: unknown }>): Promise<void> {
    await this.#call("/send", { view, ...report })
  }

  /** THE MODEL SELECTION: the operator moves the machine onto a catalog
   * entry; the authoritative post-selection page returns. */
  selectModel(name: string): Promise<TracePage> {
    return this.#call("/model", { name }) as Promise<TracePage>
  }

  /** THE INSTALLATION: the operator binds one Tree under a label in the
   * namespace; the authoritative post-reseed page returns. */
  install(label: string, tree: string): Promise<TracePage> {
    return this.#call("/install", { label, tree }) as Promise<TracePage>
  }

  /** THE RESOURCE DECLARATION: the operator moves the machine's walls and
   * ceilings; the authoritative post-declaration page returns. */
  declareResources(update: Readonly<Record<string, number | null>>): Promise<TracePage> {
    return this.#call("/resources", update) as Promise<TracePage>
  }

  /** The console interrupt returns the authoritative post-transition page.
   * Repeating it is a no-op with the same observable state. */
  interrupt(): Promise<TracePage> {
    return this.#call("/interrupt", {}) as Promise<TracePage>
  }
}
