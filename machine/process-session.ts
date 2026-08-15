import { fault } from "../core/fault.ts"
import type { Bytes } from "../core/codec.ts"
import type { ProcessId } from "../core/names.ts"
import type { Process, ProcessBridge, ProcessFrame } from "../ports/computer.ts"

/** §11.4: writes after closure or exit — minted here, matched by the
 * stdin systool. */
export const STDIN_CLOSED = "stdin_closed"

export type SessionDelivery =
  | Readonly<{ kind: "frame"; frame: ProcessFrame }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>
  | Readonly<{ kind: "lost" }>
  | Readonly<{ kind: "suspended" }>

/** The terminal kind (§15.8): only a recorded exit proves termination;
 * `suspended` is the machine's own shutdown catching a LIVE session — a
 * pause the next boot revives (§11.13); everything else is `lost` —
 * uncertainty, never proof. */
export type SessionTerminal = "exit" | "lost" | "suspended"

/**
 * ProcessSession — one active process and its ordered event drain
 * (§11.4, §20). The sole consumer of `events()` with exactly one drain
 * under its own lifetime signal: order preserved, exactly one terminal
 * exit, nothing after it; stream completion without exit is an adapter
 * fault recorded as `lost`. A Step abort cancels only that Step's wait —
 * never the drain or the process. Stdin writes fault after closure or
 * exit. The terminal kind exists only as the resolution of the one
 * terminal promise, settled after the terminal delivery is durable — an
 * answer before durability is unrepresentable.
 */
export class ProcessSession {
  readonly id: ProcessId
  private readonly process: Process
  private readonly bridge: ProcessBridge | undefined
  private readonly deliver: (delivery: SessionDelivery) => Promise<void>
  private readonly lifetime = new AbortController()
  private stdinClosed = false
  private terminalSeen = false
  private suspending = false
  private readonly terminalDurable: Promise<SessionTerminal>
  private resolveTerminal!: (kind: SessionTerminal) => void

  constructor(
    id: ProcessId,
    process: Process,
    bridge: ProcessBridge | undefined,
    deliver: (delivery: SessionDelivery) => Promise<void>,
  ) {
    this.id = id
    this.process = process
    this.bridge = bridge
    this.deliver = deliver
    this.terminalDurable = new Promise((resolve) => {
      this.resolveTerminal = resolve
    })
  }

  /** The one drain. Delivery is awaited per unit, so FIFO order is
   * observed order (§11.9). Every path that is not a durable exit falls
   * to the `lost` resolution in `finally` — the first resolution wins. */
  async drive(): Promise<void> {
    try {
      for await (const event of this.process.events(this.lifetime.signal)) {
        if (event.kind === "exit") {
          if (this.bridge !== undefined) {
            for (const frame of this.bridge.finish()) await this.deliver({ kind: "frame", frame })
          }
          this.terminalSeen = true
          // §11.13: a death the machine's own shutdown caused is a PAUSE —
          // the one drain records `suspended` instead of the exit, and the
          // next boot revives the program from the record.
          if (this.suspending) {
            await this.deliver({ kind: "suspended" })
            this.resolveTerminal("suspended")
            return
          }
          await this.deliver({ kind: "exit", code: event.code, signal: event.signal })
          this.resolveTerminal("exit")
          return
        }
        const frames: readonly ProcessFrame[] =
          this.bridge !== undefined ? this.bridge.accept(event) : [{ stream: event.kind, part: { kind: "bytes", bytes: event.bytes } }]
        for (const frame of frames) await this.deliver({ kind: "frame", frame })
      }
      this.terminalSeen = true
      await this.flushTail()
      await this.deliver({ kind: "lost" }) // §11.4: completion without exit is an adapter fault
    } catch {
      this.terminalSeen = true
      await this.flushTail()
      await this.deliver({ kind: "lost" }).catch(() => undefined) // a dead drain records uncertainty, best effort
    } finally {
      this.resolveTerminal("lost")
      this.lifetime.abort()
    }
  }

  /** §11.6: the bridge's buffered tail is evidence, not framing state to
   * discard — flushed best-effort before a lost verdict; a broken bridge
   * or a failing delivery must not mask the lost record. */
  private async flushTail(): Promise<void> {
    if (this.bridge === undefined) return
    try {
      for (const frame of this.bridge.finish()) await this.deliver({ kind: "frame", frame })
    } catch {
      // the lost record still lands
    }
  }

  async write(bytes: Bytes, signal: AbortSignal): Promise<number> {
    if (this.stdinClosed || this.terminalSeen) {
      // §14.10: the refusal teaches the mend — a live model closed a
      // shared terminal's stdin with a stray end:true poke, read a
      // bare {process} back, and misreported the still-running app as
      // dead; the closed road never reopens, but the process and the
      // ways out must be stated.
      throw fault(STDIN_CLOSED, {
        process: this.id,
        mend: "this process's stdin was closed by an earlier end:true write and never reopens; the process itself may still RUN (the registry and its view tell) — sys_stop ends it, a fresh spawn regains a writable road; end:true belongs only on the LAST write of a stdin-consuming program",
      }) // §11.4
    }
    return this.process.writeStdin(bytes, signal)
  }

  /** §14.13: one idempotent closure — the Computer callee's EOF and the
   * first phase of stop are the same gesture. */
  async closeStdin(): Promise<void> {
    if (this.stdinClosed) return
    this.stdinClosed = true
    await this.process.closeStdin().catch(() => undefined)
  }

  /**
   * §11.4: `stop()` closes stdin idempotently, waits a grace period,
   * then escalates; the drain continues throughout and only the recorded
   * exit proves termination. Resolves with the terminal kind after the
   * terminal record's delivery is durable (§15.8).
   */
  async stop(graceMs: number): Promise<SessionTerminal> {
    await this.closeStdin()
    if (!(await this.terminalWithin(graceMs))) {
      await this.process.stop()
      if (!(await this.terminalWithin(graceMs))) {
        await this.process.stop() // the adapter escalates on its second ask
      }
    }
    return this.terminalDurable
  }

  /** §11.13: shutdown's stop — the same escalation, but the terminal the
   * drain records is `suspended`: the machine pausing its own live
   * session is not the process dying, and the next boot revives it. */
  async suspend(graceMs: number): Promise<SessionTerminal> {
    this.suspending = true
    return this.stop(graceMs)
  }

  /** §11.5: the launch watch's one question — settled within the window?
   * Resolution rides `terminalDurable`, so a true answer means the
   * terminal record and its delivery are already durable. */
  terminalWithin(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms)
      void this.terminalDurable.then(() => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }
}
