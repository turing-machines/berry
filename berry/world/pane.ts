/**
 * THE PANE RELAY: the client-rasterized face of a live view. The
 * application lives on the GLASS — a real browser guest the desktop
 * shell renders natively with full functionality; the human operates
 * it directly and that input never comes near the machine. The driving
 * program reaches the application through this relay: the industry's
 * debugger-attach seam (Chrome DevTools Protocol over a WebSocket)
 * carried as OPAQUE bytes — the machine never parses the driving
 * protocol, exactly as it never rasterizes a frame.
 *
 * THE ONE ENTRANCE: a pane view is PROVISIONED AT SPAWN — the machine
 * mints the drive capability and hands it to the spawned program
 * through its environment (never a block, never stdout — the token is
 * unrepresentable on the record by construction). The host side is the
 * glass shell on the origin-gated door; with exactly one host kind
 * there is no offer roster and no tenancy ledger: the latest host wire
 * wins, and replacing a host severs the live driver, because a
 * reconnected host is a fresh application surface and a stale driving
 * session must fail loudly, never talk to a stranger.
 *
 * THE RENDEZVOUS: host and driver may arrive in either order during a
 * bounded cold start. A driver with no host WAITS — its messages
 * buffered within a hard byte bound, the wait within a stated deadline
 * — and the host's arrival flushes it whole; past either bound the
 * driver is closed stating the law. This is a barrier, not a queue:
 * nothing is buffered for a host that already departed.
 *
 * State is EPHEMERAL, beside the process registry: a pane dies with
 * its process, and revival re-provisions the relay with a fresh
 * capability before relaunching.
 */

export type PaneMessage = Readonly<{ binary: boolean; data: Uint8Array }>

/** Either side of the relay: verbatim bytes in, one stated close. */
export type PaneSink = Readonly<{
  relay: (message: PaneMessage) => void
  close: (code: number, reason: string) => void
}>

/** WS close codes on the private range — each states its law. */
export const PANE_HOST_ABSENT = 4404
export const PANE_REPLACED = 4408
export const PANE_HOST_DEPARTED = 4410
export const PANE_ENDED = 4499

/** The one teaching a dead pane closes every wire with. */
const ENDED_REASON = "the pane ended with its process"

const RENDEZVOUS_MS = 15_000
const RENDEZVOUS_BUFFER_BYTES = 4 * 1024 * 1024

type PendingDriver = { readonly sink: PaneSink; readonly buffered: PaneMessage[]; bufferedBytes: number; readonly timer: ReturnType<typeof setTimeout> }

export class PaneSession {
  readonly process: string
  #host: PaneSink | undefined
  #driver: PaneSink | undefined
  #pending: PendingDriver | undefined
  #closed = false
  #driven = false
  readonly #rendezvousMs: number
  readonly #onDriven: (() => void) | undefined

  /** `onDriven` fires once, at the program's first drive attach — the
   * pane's liveness evidence: a program that dies before driving never
   * drove, and the view it asked for never stood. */
  constructor(process: string, rendezvousMs = RENDEZVOUS_MS, onDriven?: () => void) {
    this.process = process
    this.#rendezvousMs = rendezvousMs
    this.#onDriven = onDriven
  }

  /** Whether the program ever attached its drive wire: the view stands from then on. */
  get driven(): boolean {
    return this.#driven
  }

  /** The glass shell asks to host. Latest wins: a standing host is
   * replaced and its live driver severed; a PENDING driver spoke to no
   * host yet, so the barrier holds it and the new host flushes it. */
  attachHost(sink: PaneSink): (() => void) | undefined {
    if (this.#closed) {
      sink.close(PANE_ENDED, ENDED_REASON)
      return undefined
    }
    if (this.#host !== undefined) {
      this.#host.close(PANE_REPLACED, "pane host replaced")
      const live = this.#driver
      this.#driver = undefined
      live?.close(PANE_HOST_DEPARTED, "pane host replaced — reconnect the drive wire")
    }
    this.#host = sink
    this.#flushPending()
    return () => {
      if (this.#host !== sink) return
      this.#host = undefined
      this.#severDriver(PANE_HOST_DEPARTED, "pane host departed")
    }
  }

  /** The program's driving tool connects. With a host standing it goes
   * live at once; without one it WAITS at the bounded barrier, because
   * spawn provisions the relay before any UI necessarily mounted the
   * pane, and a correct driver must not lose to normal client startup. */
  attachDriver(sink: PaneSink): (() => void) | undefined {
    if (this.#closed) {
      sink.close(PANE_ENDED, ENDED_REASON)
      return undefined
    }
    this.#severDriver(PANE_REPLACED, "pane driver replaced")
    if (!this.#driven) {
      this.#driven = true
      this.#onDriven?.()
    }
    if (this.#host !== undefined) {
      this.#driver = sink
      return () => {
        if (this.#driver === sink) this.#driver = undefined
      }
    }
    const timer = setTimeout(() => {
      if (this.#pending?.sink === sink) {
        this.#pending = undefined
        sink.close(PANE_HOST_ABSENT, `no glass hosted this pane within ${this.#rendezvousMs}ms — open the desktop shell and its dock tab, then reconnect`)
      }
    }, this.#rendezvousMs)
    timer.unref?.()
    this.#pending = { sink, buffered: [], bufferedBytes: 0, timer }
    return () => {
      if (this.#pending?.sink === sink) {
        clearTimeout(this.#pending.timer)
        this.#pending = undefined
      }
      if (this.#driver === sink) this.#driver = undefined
    }
  }

  /** Driving bytes cross verbatim; at the rendezvous barrier they
   * buffer within the hard bound; a host that vanished mid-message
   * severs the driver instead of dropping commands silently. */
  fromDriver(message: PaneMessage): void {
    if (this.#host !== undefined) {
      this.#host.relay(message)
      return
    }
    const pending = this.#pending
    if (pending !== undefined) {
      const grown = pending.bufferedBytes + message.data.byteLength
      if (grown > RENDEZVOUS_BUFFER_BYTES) {
        this.#dropPending(PANE_HOST_ABSENT, "the rendezvous buffer overflowed before any glass hosted this pane — the barrier bounds bytes as well as time")
        return
      }
      pending.buffered.push(message)
      pending.bufferedBytes = grown
      return
    }
    this.#severDriver(PANE_HOST_DEPARTED, "pane host departed")
  }

  fromHost(message: PaneMessage): void {
    this.#driver?.relay(message)
  }

  /** Death disconnects: both sides learn the end and their transports
   * close; nothing of this session survives. */
  end(): void {
    if (this.#closed) return
    this.#closed = true
    this.#host?.close(PANE_ENDED, ENDED_REASON)
    this.#host = undefined
    this.#severDriver(PANE_ENDED, ENDED_REASON)
  }

  #flushPending(): void {
    const pending = this.#pending
    if (pending === undefined || this.#host === undefined) return
    clearTimeout(pending.timer)
    this.#pending = undefined
    this.#driver = pending.sink
    for (const message of pending.buffered) this.#host.relay(message)
  }

  #dropPending(code: number, reason: string): void {
    const pending = this.#pending
    if (pending === undefined) return
    clearTimeout(pending.timer)
    this.#pending = undefined
    pending.sink.close(code, reason)
  }

  #severDriver(code: number, reason: string): void {
    const driver = this.#driver
    this.#driver = undefined
    driver?.close(code, reason)
    this.#dropPending(code, reason)
  }
}
