import type { ComputerProcess } from "./computer.ts"

/** ONE PROCESS, driven to its end. A session drains the Computer's events
 * onto one delivery road and settles exactly one terminal: `exit` when
 * the process ended on its own, `suspended` when the machine put it to
 * sleep, `lost` when its events ended without an exit or a stop could not
 * end it. A stop escalates — close stdin, then stop, then stop again —
 * each step given the same grace, and a terminal may be deferred so a
 * stop's receipt can consume it or release it back onto the road. */

export type SessionTerminal = "exit" | "lost" | "suspended"

/** What the upstream said to the machine's one GET, or why it said nothing:
 * the status, the media type, and the BODY AS RECEIVED — its byte count
 * beside the length the headers declared, because a 200 whose body never
 * came renders blank (a live model's server returned its bytes to nobody
 * and the probe, having cancelled the body, called the page healthy twice). */
export type RouteEvidence =
  | Readonly<{ status: number; mediaType?: string; bytes: number; declared?: number; truncated?: true; title?: string; ms: number }>
  | Readonly<{ error: string; ms: number }>

/** One event on a session's road: a stream frame, a terminal, a revival,
 * or the registry's evidence that a view stands. */
export type Delivery =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>
  | Readonly<{ kind: "lost" | "suspended" | "revived" }>
  | Readonly<{ kind: "route"; title?: string; upstream: RouteEvidence }>
  | Readonly<{ kind: "pane"; title: string }>

/** One bounded wait: the promise settles, the wall passes, or the wait is
 * aborted — the one spelling every process-termination watch races by. */
export const settledWithin = (settled: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<"settled" | "timeout" | "aborted"> => {
  if (signal?.aborted === true) return Promise.resolve("aborted")
  return new Promise((resolve) => {
    let done = false
    const finish = (value: "settled" | "timeout" | "aborted"): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      resolve(value)
    }
    const abort = (): void => finish("aborted")
    const timer = setTimeout(() => finish("timeout"), ms)
    signal?.addEventListener("abort", abort, { once: true })
    void settled.then(() => finish("settled"))
  })
}

export class ProcessSession {
  readonly #process: ComputerProcess
  readonly #deliver: (delivery: Delivery) => Promise<void>
  readonly #terminal: Promise<SessionTerminal>
  #resolveTerminal: ((terminal: SessionTerminal) => void) | undefined
  #stdinClosed = false
  #terminalSeen = false
  #suspending = false
  #deferTerminal = false
  #deferredTerminal: Delivery | undefined

  constructor(process: ComputerProcess, deliver: (delivery: Delivery) => Promise<void>) {
    this.#process = process
    this.#deliver = deliver
    this.#terminal = new Promise((resolve) => { this.#resolveTerminal = resolve })
  }

  async drive(): Promise<void> {
    try {
      for await (const event of this.#process.events()) {
        if (this.#terminalSeen) return
        if (event.kind === "exit") {
          if (this.#suspending) {
            await this.#finish({ kind: "suspended" }, "suspended")
          } else {
            await this.#finish(event, "exit")
          }
          return
        }
        await this.#deliver(event)
      }
      await this.#finish({ kind: "lost" }, "lost")
    } catch {
      if (this.#terminalSeen) return
      await this.#finish({ kind: "lost" }, "lost").catch(() => undefined)
    }
  }

  async write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    if (this.#stdinClosed || this.#terminalSeen) throw new Error("process stdin is closed")
    return this.#process.write(bytes, signal)
  }

  async close(): Promise<void> {
    if (this.#stdinClosed) return
    this.#stdinClosed = true
    await this.#process.close().catch(() => undefined)
  }

  async stop(graceMs: number, options: Readonly<{ suspending?: boolean; deferTerminal?: boolean }> = {}): Promise<SessionTerminal> {
    this.#suspending = options.suspending ?? false
    this.#deferTerminal = options.deferTerminal ?? false
    await this.close()
    if (!await this.terminalWithin(graceMs)) {
      await this.#process.stop()
      if (!await this.terminalWithin(graceMs)) {
        await this.#process.stop()
        if (!await this.terminalWithin(graceMs)) {
          await this.#finish({ kind: "lost" }, "lost").catch(() => undefined)
        }
      }
    }
    return this.#terminal
  }

  terminal(): Promise<SessionTerminal> {
    return this.#terminal
  }

  releaseTerminal(): void {
    this.#deferTerminal = false
    const delivery = this.#deferredTerminal
    this.#deferredTerminal = undefined
    if (delivery !== undefined) void this.#deliver(delivery).catch(() => undefined)
  }

  consumeTerminal(): void {
    this.#deferTerminal = false
    this.#deferredTerminal = undefined
  }

  async terminalWithin(ms: number): Promise<boolean> {
    return await settledWithin(this.#terminal, ms) === "settled"
  }

  async #finish(delivery: Delivery, terminal: SessionTerminal): Promise<void> {
    if (this.#terminalSeen) return
    this.#terminalSeen = true
    try {
      if (this.#deferTerminal) this.#deferredTerminal = delivery
      else await this.#deliver(delivery)
    } finally {
      this.#resolveTerminal?.(terminal)
    }
  }
}

/** THE METERED LINE: a run of identical consecutive lines is zero new
 * information after the first — a framework's access log, a heartbeat, a
 * retry loop's refrain — so the projection keeps the first line and counts
 * the rest, instead of teaching the producer to silence its log (computer
 * work once demanded it in two sentences). Exact equality of whole lines,
 * never a reading of their content; a blank run stays as it is. The frame's
 * byte count on the receipt remains the bytes that came. */
export const meterRepeats = (text: string): string => {
  const lines = text.split("\n")
  const out: string[] = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at] as string
    let run = 1
    while (line !== "" && lines[at + run] === line) run += 1
    out.push(line)
    if (run >= 3) out.push(`[the same line ${run - 1} more times]`)
    at += run
  }
  return out.join("\n")
}

/** The one reading of maybe-text bytes: strict UTF-8 or nothing — the
 * classifier every output projection shares (inline text vs payload). */
export const utf8Text = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}
