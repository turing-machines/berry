import type { BlobReceipt, SightPage, TracePage, WireDraft, WireFault } from "../../../server/wire.ts"
import { recordsOfBundle } from "../../../server/wire.ts"

/** The client's side of the endpoint: plain JSON over fetch; every non-2xx is
 * the one fault envelope, rethrown as a Fault the UI can state with. */

export type Fault = Readonly<{ code: string; hint?: string }>

/** A payload reference as the client carries it — where the payload is
 * (a `sha256:…` address, or a `disk/…` path) and the name it wore. */
export type MediaRef = Readonly<{ block: string; name?: string }>

/** A fault's one human line — the error message and the notification bar share it. */
export const faultLine = (fault: Fault): string => (fault.hint === undefined ? fault.code : `${fault.code} — ${fault.hint}`)

export class FaultError extends Error {
  readonly fault: Fault
  constructor(fault: Fault) {
    super(faultLine(fault))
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

  /** The one URL for either notation of "where the payload is": a
   * `sha256:…` address reads the pinned bytes (/blob — served immutable,
   * an address is a checksum, so the browser may cache forever), a
   * `disk/…` path reads the stored file as it is now (/file). */
  payloadUrl = (ref: string): string =>
    ref.startsWith("disk/") ? `${this.base}/file?path=${encodeURIComponent(ref)}` : `${this.base}/blob?descriptor=${encodeURIComponent(ref)}`

  /** The envelope law, stated once: every non-2xx body is
   * { fault: { code, hint? } } — rethrown as a FaultError. */
  private async unwrap(res: Response): Promise<unknown> {
    const held = (await res.json()) as unknown
    if (!res.ok) throw new FaultError((held as WireFault).fault ?? { code: `http_${res.status}` })
    return held
  }

  private async call(path: string, body?: unknown): Promise<unknown> {
    return this.unwrap(await fetch(`${this.base}${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }))
  }

  trace(): Promise<TracePage> {
    return this.call("/trace") as Promise<TracePage>
  }

  /** THE SIGHT: what a context sees when it next runs — the compiler's
   * own answer (§12.3). Bare for the current context, by process record
   * address for a saved image. */
  sight(process?: string): Promise<SightPage> {
    return this.call(process === undefined ? "/compile" : `/compile?process=${encodeURIComponent(process)}`) as Promise<SightPage>
  }

  /** The operator's post: mail a note into a suspended context — the
   * successor commits, one input names the act, delivery is the
   * switch-in's. */
  async post(to: string, input: string): Promise<void> {
    await this.call("/post", { to, input })
  }

  /** The reach of one committed root — how the client reads stored trees
   * (the model catalog) without a second endpoint: the bundle's record
   * region, in tape order, the ROOT last. */
  async closure(root: string): Promise<readonly WireDraft[]> {
    const res = await fetch(`${this.base}/closure?root=${encodeURIComponent(root)}`)
    if (!res.ok) await this.unwrap(res)
    return recordsOfBundle(await res.text())
  }

  /** The blob endpoint's write side: the browser streams the file's body —
   * the blob store streams, a video never stands whole in this process. The
   * media type is the spiller's DECLARATION (the composer names it). */
  async upload(payload: Blob | ArrayBuffer, mediaType: string): Promise<BlobReceipt> {
    const res = await fetch(`${this.base}/blob`, { method: "POST", headers: { "content-type": mediaType }, body: payload })
    return (await this.unwrap(res)) as BlobReceipt
  }

  async send(text: string, attachments?: readonly MediaRef[]): Promise<void> {
    await this.call("/send", {
      ...(text === "" ? {} : { text }),
      ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
    })
  }

  /** The console interrupt: cut the running turn. The endpoint answers 409
   * when nothing runs — the caller treats that as a quiet no-op. */
  async interrupt(): Promise<void> {
    await this.call("/interrupt", {})
  }

  // closing the trace is the operator's ENDPOINT act (POST /close, e.g. by
  // curl) — the chat carries no switch that ends a machine forever
}
