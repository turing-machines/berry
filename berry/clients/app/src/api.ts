import type { HeadsPage, TracePage, WireFault } from "../../../server/wire.ts"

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

  private async call(path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${this.base}${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) })
    const held = (await res.json()) as unknown
    if (!res.ok) {
      const fault = (held as WireFault).fault
      throw new FaultError(fault ?? { code: `http_${res.status}` })
    }
    return held
  }

  heads(): Promise<HeadsPage> {
    return this.call("/heads") as Promise<HeadsPage>
  }

  trace(head: string): Promise<TracePage> {
    return this.call(`/trace?head=${encodeURIComponent(head)}`) as Promise<TracePage>
  }

  async boot(head: string, input?: string): Promise<void> {
    await this.call("/boot", { head, ...(input === undefined ? {} : { input }) })
  }

  async send(head: string, text: string): Promise<void> {
    await this.call("/send", { head, text })
  }

  async close(head: string): Promise<void> {
    await this.call("/close", { head })
  }
}
