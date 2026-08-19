import type { TracePage, WireFault } from "../../../server/wire.ts"

/** The client's side of the door: plain JSON over fetch; every non-2xx is
 * the one fault envelope, rethrown as a Fault the UI can teach with. */

export type Fault = Readonly<{ code: string; hint?: string }>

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

  /** The blob door's read side: a descriptor's payload, served immutable —
   * an address is a checksum, so the browser may cache forever. */
  blobUrl = (descriptor: string): string => `${this.base}/blob?descriptor=${encodeURIComponent(descriptor)}`

  private async call(path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${this.base}${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) })
    const held = (await res.json()) as unknown
    if (!res.ok) {
      const fault = (held as WireFault).fault
      throw new FaultError(fault ?? { code: `http_${res.status}` })
    }
    return held
  }

  trace(): Promise<TracePage> {
    return this.call("/trace") as Promise<TracePage>
  }

  async send(text: string): Promise<void> {
    await this.call("/send", { text })
  }

  async close(): Promise<void> {
    await this.call("/close", {})
  }
}
