import type { ComputerEvent, ComputerProcess, ProcessStatus } from "./computer.ts"
import type { Liveness } from "../processor/liveness.ts"
import { concat, type Observation } from "./receipt.ts"
import type { FileStat } from "./files.ts"

/** An observation of a live process ends when it exits, when its output has been quiet this long, or at the caller's bound. */
const SETTLE_MS = 500

/** What one foreground run delivered: everything the line said, whether the wall stood first, the bytes produced,
 * and past the wall the liveness of the line that goes on. */
export type Run = Readonly<{ events: readonly ComputerEvent[]; timedOut: boolean; ms: number; truncated: boolean; produced: number; liveness?: Liveness }>

/** What an observation waits for: the next pause in output (the default), or the exit itself. */
export type Until = "output" | "exit"

/** Adjacent chunks of one stream are one chunk: a split point carries no information. */
const coalesce = (events: readonly ComputerEvent[]): ComputerEvent[] => {
  const out: ComputerEvent[] = []
  for (const event of events) {
    const last = out.at(-1)
    if (event.kind !== "exit" && last !== undefined && last.kind === event.kind) out[out.length - 1] = { kind: event.kind, bytes: concat(last.bytes, event.bytes) }
    else out.push(event)
  }
  return out
}

/** The length of a trailing incomplete UTF-8 sequence: 0 through 3 bytes still waiting for their continuation. */
const incompleteTail = (bytes: Uint8Array): number => {
  for (let back = 1; back <= 3 && back <= bytes.length; back += 1) {
    const byte = bytes[bytes.length - back]!
    if ((byte & 0b1100_0000) === 0b1000_0000) continue
    const need = byte >= 0xf0 && byte <= 0xf4 ? 4 : byte >= 0xe0 && byte <= 0xef ? 3 : byte >= 0xc2 && byte <= 0xdf ? 2 : 1
    return need > back ? back : 0
  }
  return 0
}

/** One attachment, one reader: an attachment reads one process's journal onto the machine's road, holding a cursor per
 * stream (the bytes delivered so far), a bound on what it will hold, and the process's end when it comes. It knows
 * nothing of tools or receipts: the tools ask it to run, observe, write, stop or let go. */
export class ProcessAttachment {
  readonly #process: ComputerProcess
  readonly #limit: number
  readonly #events: ComputerEvent[] = []
  readonly #waiters = new Set<() => void>()
  readonly #driving: Promise<void>
  readonly #launched = performance.now()
  readonly #delivered = { stdout: 0, stderr: 0 }
  /** The cursors of the look: the group's CPU time and bytes written at the previous look, and when it was, so a
   * look delivers what was used since and over how long. */
  #cpuMs: number | undefined
  #writtenBytes = 0
  #lookedAt: number | undefined
  #status: Promise<ProcessStatus | undefined> | undefined
  #bytes = 0
  #done = false
  #exit: Extract<ComputerEvent, { kind: "exit" }> | undefined

  /** Whether the attachment began as a foreground line: past its wall such a line is read to its end by default. */
  readonly line: boolean
  /** The shell line the process runs, when this machine launched it; a process attached through its journal has none. */
  readonly command: string | undefined
  /** The workspace as the machine surveyed it when this process was launched or let go, so the receipt of its stop
   * names the files it wrote since (caffe-cifar-10 2026-09-10: a partial download's size probed after three of four stops). */
  survey: Readonly<{ files: readonly FileStat[]; partial: boolean }> | undefined

  constructor(process: ComputerProcess, limit: number, line = false, command?: string) {
    this.#process = process
    this.#limit = limit
    this.line = line
    this.command = command
    this.#driving = this.#drive()
  }

  get cwd(): string {
    return this.#process.cwd
  }

  get journal(): string | undefined {
    return this.#process.journal
  }

  get exited(): boolean {
    return this.#done
  }

  /** The exit event once the process has ended with one; an ended process without it was lost, not exited. */
  get exit(): Extract<ComputerEvent, { kind: "exit" }> | undefined {
    return this.#exit
  }

  /** What the ledger says of an attachment: its age, how much it has said, its liveness since the last look while it
   * lives, and that its stdin is not held when the process was attached through its journal, so a write to it is
   * known refused before it is tried. A look moves the cursor: the receipt's "since the last look" and the
   * observation's are one cursor. */
  async standing(): Promise<Readonly<{ ms: number; outputBytes: number; liveness?: Liveness; stdin?: "not held" }>> {
    const liveness = await this.look()
    return { ms: Math.round(performance.now() - this.#launched), outputBytes: this.#bytes, ...(liveness === undefined ? {} : { liveness }), ...(this.#process.attached ? { stdin: "not held" as const } : {}) }
  }

  /** Resolves when the process has ended, with its exit event when one arrived and the output bytes it produced. */
  get ended(): Promise<Readonly<{ exit: Extract<ComputerEvent, { kind: "exit" }> | undefined; bytes: number; truncated: boolean }>> {
    return this.#driving.then(() => ({ exit: this.#exit, bytes: this.#bytes, truncated: this.#bytes > this.#limit }))
  }

  /** A process that has exited takes nothing: the write is 0 and the exit is delivered by the observation that follows. */
  async write(bytes: Uint8Array, end: boolean, signal?: AbortSignal): Promise<number> {
    if (this.#done) return 0
    const written = bytes.length === 0 ? 0 : await this.#process.write(bytes, signal)
    if (end) await this.#process.close()
    return written
  }

  /** One bounded observation: until the output pauses (the default) or until the exit, never past the bound. While
   * the process lives, an incomplete trailing UTF-8 sequence waits for its continuation. */
  async observe(timeoutMs: number, signal?: AbortSignal, until: Until = "output"): Promise<Observation> {
    const deadline = performance.now() + timeoutMs
    while (!this.#done) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      const settling = until === "output" && this.#events.length > 0
      const woke = await this.#wait(settling ? Math.min(SETTLE_MS, remaining) : remaining, signal)
      if (settling && !woke) break
    }
    return this.#deliver()
  }

  /** A foreground run: to termination, or to the wall, where the wait ends and the process goes on (the wall
   * releases the line: the caller keeps the attachment as a process). Everything it said so far is delivered. */
  async run(wallMs: number, signal?: AbortSignal): Promise<Run> {
    const started = performance.now()
    const deadline = started + wallMs
    while (!this.#done) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      await this.#wait(remaining, signal)
    }
    const timedOut = !this.#done
    const { events, liveness } = await this.#deliver()
    return { events, timedOut, ms: Math.round(performance.now() - started), truncated: this.#bytes > this.#limit, produced: this.#bytes, ...(liveness === undefined ? {} : { liveness }) }
  }

  async stop(): Promise<Observation> {
    await this.#process.stop()
    await this.#driving
    return this.observe(0)
  }

  /** The machine lets go: no further output is read, and the process stays as the computer keeps it. */
  release(): void {
    this.#process.release()
  }

  async #deliver(): Promise<Observation> {
    // Await external observation before consuming output: a failed look cannot lose bytes,
    // and an exit received while it waits belongs to this same receipt.
    const liveness = await this.look()
    const events = coalesce(this.#events.splice(0))
    const last = events.at(-1)
    if (!this.#done && last !== undefined && last.kind !== "exit") {
      const held = incompleteTail(last.bytes)
      if (held > 0) {
        this.#events.unshift({ kind: last.kind, bytes: last.bytes.slice(last.bytes.length - held) })
        const kept = last.bytes.slice(0, last.bytes.length - held)
        if (kept.length === 0) events.pop()
        else events[events.length - 1] = { kind: last.kind, bytes: kept }
      }
    }
    for (const event of events) if (event.kind !== "exit") this.#delivered[event.kind] += event.bytes.length
    return { state: this.#done ? "exited" : "running", events, truncated: this.#bytes > this.#limit, delivered: { ...this.#delivered }, ...(liveness === undefined ? {} : { liveness }) }
  }

  /** One look at the live process: the computer's totals against the cursor, the cursor moved to them. */
  async look(): Promise<Liveness | undefined> {
    if (this.#done) return undefined
    // Overlapping readers share the physical look, then each advances the one
    // cursor. No old response can arrive after a newer one and move it backwards.
    const pending = this.#status ??= Promise.resolve().then(() => this.#process.status?.())
    let status: ProcessStatus | undefined
    try { status = await pending }
    finally { if (this.#status === pending) this.#status = undefined }
    if (this.#done || status === undefined) return undefined
    const now = performance.now()
    const liveness: Liveness = {
      cpuMs: Math.max(0, status.cpuMs - (this.#cpuMs ?? 0)),
      writtenBytes: Math.max(0, status.writtenBytes - this.#writtenBytes),
      sinceMs: Math.max(0, Math.round(now - (this.#lookedAt ?? this.#launched))),
      since: this.#cpuMs === undefined ? "launch" : "look",
      ...(status.youngest === undefined ? {} : { youngest: status.youngest }),
    }
    this.#cpuMs = status.cpuMs
    this.#writtenBytes = status.writtenBytes
    this.#lookedAt = now
    return liveness
  }

  async #drive(): Promise<void> {
    try {
      for await (const event of this.#process.events()) {
        if (event.kind === "exit") { this.#exit = event; this.#events.push(event) }
        else {
          const remaining = this.#limit - this.#bytes
          if (remaining > 0) this.#events.push({ kind: event.kind, bytes: event.bytes.slice(0, remaining) })
          this.#bytes += event.bytes.length
        }
        if (event.kind === "exit") this.#done = true
        this.#notify()
      }
    } finally {
      this.#done = true
      this.#notify()
    }
  }

  /** Resolves true when the process produced an event or ended, false when the bound elapsed first. */
  #wait(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const settle = (woke: boolean) => (): void => {
        clearTimeout(timer)
        this.#waiters.delete(notified)
        signal?.removeEventListener("abort", abort)
        resolve(woke)
      }
      const notified = settle(true)
      const abort = (): void => {
        clearTimeout(timer)
        this.#waiters.delete(notified)
        reject(signal?.reason)
      }
      const timer = setTimeout(settle(false), timeoutMs)
      this.#waiters.add(notified)
      signal?.addEventListener("abort", abort, { once: true })
    })
  }

  #notify(): void {
    for (const waiter of [...this.#waiters]) waiter()
  }
}
