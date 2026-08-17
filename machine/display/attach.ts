import type { HeadName, ProcessId } from "../../core/names.ts"
import type { JsonValue } from "../../core/json.ts"
import type { Log } from "../../ports/log.ts"
import { SILENT } from "../../ports/log.ts"
import { Focus, MODEL_FOCUS_WALL_MS, USER_FOCUS_TTL_MS } from "./focus.ts"

/**
 * The attach relay (§12): the client-hosted road of a VIEW. The
 * application lives on the CLIENT — the user's own browser, a glass
 * webview — rendered natively with full functionality; the human
 * operates it directly and that input never comes near the machine.
 * The driving program reaches the application through this relay:
 * the industry's debugger-attach seam (`chrome.debugger.attach`,
 * Playwright `connectOverCDP`) carried as OPAQUE bytes — the machine
 * never parses the driving protocol, exactly as it never parses a
 * cast's frames.
 *
 * THE ONE ENTRANCE (§12.8): an attach view is PROVISIONED AT SPAWN —
 * `sys_spawn view: { transport: "attach", offer }` — and the machine
 * mints BOTH capabilities: the DRIVE token is handed to the spawned
 * program through its environment (never a block, never stdout — the
 * token is unrepresentable on the record by construction), the HOST
 * token's path serves through /processes to the glass alone.
 *
 * THE RESERVATION (§12.8): the ask NAMES an OFFER — an opaque string
 * a client announced (§12.13) — and the session is reserved to it
 * before the program ever runs. A host wire states its client
 * identity and its offer; a mismatched offer never hosts
 * (ATTACH_OFFER_MISMATCH), so which client hosts can never depend on
 * scheduling order: a live line's fallback bridge once won the race
 * against the desktop shell and popped an external browser nobody
 * asked for. Within the offer, tenancy is STICKY to the first
 * admitted client identity: the same client's reconnect replaces its
 * old wire (latest wins), a DIFFERENT client is refused while the
 * tenancy stands (ATTACH_HELD) — a departed host's view waits for
 * its client, it never migrates silently.
 *
 * THE RENDEZVOUS (§12.8): host and driver may arrive in either order
 * during a bounded cold start. A driver with no host WAITS — its
 * messages buffered within a hard byte bound, the wait within a
 * composition-stated deadline — and the host's arrival flushes it
 * whole; past either bound the driver is closed stating the reserved
 * offer (ATTACH_HOST_ABSENT). This is a barrier, not a queue: nothing
 * is buffered for a host that already departed — a host's departure
 * severs its live driver loudly (a stale driving session must fail
 * loudly, never talk to a stranger), and one live connection per side
 * with latest wins remains the reconnect canon.
 *
 * Focus and guard verdicts apply verbatim through the same one
 * variable as every road — and the host's focus control speaks the
 * §12.11 split: `interacted` CREATES the user's claim, `present` only
 * RENEWS a standing one (a pane that merely took OS focus by mounting
 * once blocked the model as a fictional human hand). The guard's
 * `after` answers the evidence this road HAS: the reserved offer, the
 * live host's identity and the driver's presence — the human's own
 * application rendered the mutation natively, so the live host IS the
 * presentation; there are no frames to acknowledge.
 *
 * State is EPHEMERAL, beside the process registry: an attach dies
 * with its process; a machine restart holds none — revival
 * re-provisions the relay with the RECORDED offer BEFORE relaunching,
 * so a revived driver wakes with fresh capabilities in its
 * environment and the reservation is never weakened to "any".
 */

/** One relayed unit — verbatim bytes, text/binary preserved, because
 * the foreign protocol's own framing is not the machine's business. */
export type AttachMessage = Readonly<{ binary: boolean; data: Uint8Array }>

/** The drive side: a foreign tool speaking its own protocol — relay
 * and severance are the only gestures it ever sees. */
export type DriveSink = Readonly<{
  relay: (message: AttachMessage) => void
  close: (code: number, reason: string) => void
}>

/** The host side: Berry client software on the framed wire — relayed
 * bytes plus the machine's control events (status, end). */
export type HostSink = Readonly<{
  relay: (message: AttachMessage) => void
  control: (event: string, data: JsonValue) => void
  close: (code: number, reason: string) => void
}>

/** WS close codes on the private range — each states its law. */
export const ATTACH_HOST_ABSENT = 4404
export const ATTACH_REPLACED = 4408
export const ATTACH_HOST_DEPARTED = 4410
/** §12.8: the host's stated offer is not this view's reservation. */
export const ATTACH_OFFER_MISMATCH = 4403
/** §12.8: tenancy is sticky — another client holds (or held) this view. */
export const ATTACH_HELD = 4409
export const ATTACH_ENDED = 4499

/** §12.8: the rendezvous bounds — a barrier, never a queue. The byte
 * bound covers a driving client's opening burst (a CDP handshake is
 * small); the deadline is composition's to restate. */
export const DEFAULT_RENDEZVOUS_MS = 15_000
const RENDEZVOUS_BUFFER_BYTES = 4 * 1024 * 1024

export type AttachParts = Readonly<{
  /** Capability minting is composition's randomness, handed in. */
  mint: () => string
  /** §19.3/§10.14: the machine's ONE time sense is supplied, never
   * ambient — a `= Date.now` default here left production on a second
   * clock the witnesses never saw. */
  now: () => number
  /** §11.16 at the relay: composition's record-plane redactor learns
   * every live token the moment it exists (see CastParts.conceal). */
  conceal?: (name: string, token: string) => void
  /** §12.12: lifecycle is evidence the glass may watch — fired on a
   * host or driver arriving or leaving, so the /processes projection
   * invalidates and a waiting pane turns live without polling blind. */
  changed?: (head: HeadName) => void
  /** §12.8: the driver's host-rendezvous deadline. */
  rendezvousMs?: number
  log?: Log
}>

/** §12.8: the spawn ask as the register receives it — `offer` is the
 * reservation, `label` captions the dock seat (an application's name,
 * never page content). */
export type AttachAsk = Readonly<{ offer: string; label: string; raise: boolean }>

/** §12.12: the session's facts as ONE snapshot — what /processes and
 * the MMI regions project; nothing here is a claim. */
export type AttachFacts = Readonly<{ offer: string; host?: string; hostConnected: boolean; driverConnected: boolean }>

type PendingDriver = { readonly sink: DriveSink; readonly buffered: AttachMessage[]; bufferedBytes: number; readonly timer: ReturnType<typeof setTimeout> }

export class AttachSession {
  readonly head: HeadName
  readonly process: ProcessId
  readonly label: string
  readonly offer: string
  readonly hostToken: string
  readonly driveToken: string
  readonly focus: Focus

  private host: HostSink | undefined
  /** §12.8 tenancy: the first ADMITTED client identity, remembered
   * across departure for the session's life — a departed host's view
   * waits for its client. */
  private hostClient: string | undefined
  private driver: DriveSink | undefined
  private pending: PendingDriver | undefined
  private closed = false
  private readonly rendezvousMs: number
  private readonly log: Log
  private readonly changed: () => void

  constructor(
    head: HeadName,
    process: ProcessId,
    ask: AttachAsk,
    driveToken: string,
    hostToken: string,
    log: Log,
    changed: () => void = () => undefined,
    now: () => number,
    rendezvousMs: number = DEFAULT_RENDEZVOUS_MS,
  ) {
    this.head = head
    this.process = process
    this.label = ask.label
    this.offer = ask.offer
    this.hostToken = hostToken
    this.driveToken = driveToken
    this.rendezvousMs = rendezvousMs
    this.log = log
    this.changed = changed
    this.focus = new Focus(now)
  }

  private statusData(): JsonValue {
    return { holder: this.focus.holder() ?? null }
  }

  /** §12.12: the one snapshot every projection derives from — the
   * door, the glass and the MMI region can never disagree because
   * none of them holds a second copy. */
  facts(): AttachFacts {
    return {
      offer: this.offer,
      ...(this.hostClient === undefined ? {} : { host: this.hostClient }),
      hostConnected: this.host !== undefined,
      driverConnected: this.driver !== undefined,
    }
  }

  /** A client asks to host, stating its identity and its offer. The
   * reservation and the tenancy are enforced HERE, at the relay
   * boundary — a polite client-side yield is a convention, never the
   * law (the race class: two clients competing for a never-hosted
   * view, first connector wins, the user meets the wrong window). */
  attachHost(sink: HostSink, client?: string, offer?: string): (() => void) | undefined {
    const stated = client === undefined || client === "" ? "unknown" : client
    if ((offer ?? "") !== this.offer) {
      sink.close(ATTACH_OFFER_MISMATCH, `this view is reserved to offer "${this.offer}" — a host states its own announced offer on the wire (?offer=...)`)
      return undefined
    }
    if (this.hostClient !== undefined && this.hostClient !== stated) {
      sink.close(ATTACH_HELD, `client "${this.hostClient}" holds this view's tenancy — a departed host's view waits for its client, it never migrates silently`)
      return undefined
    }
    // The same client's reconnect replaces its old wire (latest wins),
    // and a LIVE driver is severed with it — a driver's session is
    // valid for exactly one host wire, because a reconnected host is a
    // fresh application surface and a stale driving session must fail
    // loudly, never talk to a stranger. A PENDING driver spoke to no
    // host yet, so the barrier holds it and the new host flushes it.
    if (this.host !== undefined) {
      this.host.close(ATTACH_REPLACED, "attach host replaced")
      const live = this.driver
      this.driver = undefined
      live?.close(ATTACH_HOST_DEPARTED, "attach host replaced — reconnect the drive wire")
    }
    this.host = sink
    this.hostClient = stated
    sink.control("status", this.statusData())
    this.flushPending()
    this.changed()
    return () => {
      if (this.host !== sink) return
      this.host = undefined
      this.focus.release("user")
      this.severDriver(ATTACH_HOST_DEPARTED, "attach host departed")
      this.changed()
    }
  }

  /** The program's driving tool connects. With a host standing it goes
   * live at once; without one it WAITS at the rendezvous barrier —
   * bounded in time and bytes — because spawn provisions the relay
   * before any UI necessarily mounted the pane, and a correct driver
   * must not lose to normal client startup. A previous driver is
   * replaced either way (latest wins). */
  attachDriver(sink: DriveSink): (() => void) | undefined {
    if (this.closed) {
      sink.close(ATTACH_ENDED, "attach ended")
      return undefined
    }
    this.driver?.close(ATTACH_REPLACED, "attach driver replaced")
    this.driver = undefined
    this.dropPending(ATTACH_REPLACED, "attach driver replaced")
    if (this.host !== undefined) {
      this.driver = sink
      this.changed()
      return () => {
        if (this.driver === sink) {
          this.driver = undefined
          this.changed()
        }
      }
    }
    const timer = setTimeout(() => {
      if (this.pending?.sink === sink) {
        this.pending = undefined
        sink.close(ATTACH_HOST_ABSENT, `no client hosted this view within ${this.rendezvousMs}ms — it is reserved to offer "${this.offer}"; a client announcing that offer must connect the host wire first`)
      }
    }, this.rendezvousMs)
    timer.unref?.()
    this.pending = { sink, buffered: [], bufferedBytes: 0, timer }
    return () => {
      if (this.pending?.sink === sink) {
        clearTimeout(this.pending.timer)
        this.pending = undefined
      }
      if (this.driver === sink) {
        this.driver = undefined
        this.changed()
      }
    }
  }

  private flushPending(): void {
    const pending = this.pending
    if (pending === undefined || this.host === undefined) return
    clearTimeout(pending.timer)
    this.pending = undefined
    this.driver = pending.sink
    for (const message of pending.buffered) this.host.relay(message)
  }

  private dropPending(code: number, reason: string): void {
    const pending = this.pending
    if (pending === undefined) return
    clearTimeout(pending.timer)
    this.pending = undefined
    pending.sink.close(code, reason)
  }

  private severDriver(code: number, reason: string): void {
    const driver = this.driver
    this.driver = undefined
    driver?.close(code, reason)
    this.dropPending(code, reason)
  }

  /** Driving bytes cross verbatim; at the rendezvous barrier they
   * buffer within the hard bound; a host that vanished mid-message
   * severs the driver instead of dropping commands silently. */
  fromDriver(message: AttachMessage): void {
    if (this.host !== undefined) {
      this.host.relay(message)
      return
    }
    const pending = this.pending
    if (pending !== undefined) {
      const grown = pending.bufferedBytes + message.data.byteLength
      if (grown > RENDEZVOUS_BUFFER_BYTES) {
        this.dropPending(ATTACH_HOST_ABSENT, `the rendezvous buffer overflowed before any client hosted this view (offer "${this.offer}") — the barrier bounds bytes as well as time`)
        return
      }
      pending.buffered.push(message)
      pending.bufferedBytes = grown
      return
    }
    this.severDriver(ATTACH_HOST_DEPARTED, "attach host departed")
  }

  fromHost(message: AttachMessage): void {
    this.driver?.relay(message)
  }

  /** The host STATES the human's hand on the §12.11 split: real
   * interaction CREATES the claim, presence only RENEWS a standing
   * one, absence releases. The machine never sees native input, so
   * the client is the one witness of it — but a claim born of mere
   * OS focus is unrepresentable at this seam whatever the client
   * sends. Same TTL, same variable, same inertness while the model
   * holds as every road. */
  userFocus(kind: "interacted" | "present" | "release"): JsonValue {
    if (kind === "interacted") this.focus.claim("user", USER_FOCUS_TTL_MS)
    else if (kind === "present") this.focus.refresh("user", USER_FOCUS_TTL_MS)
    else this.focus.release("user")
    return this.statusData()
  }

  /** The guard seam's verdicts, derived from the one focus variable.
   * `before` claims the model's turn; `after` releases it and answers
   * the evidence this road HAS — the reserved offer, the live host's
   * identity, the driver's presence: the human's own application
   * rendered the mutation natively, so the live host IS the
   * presentation. */
  guard(phase: JsonValue): JsonValue {
    if (phase === "before") {
      const refused = this.focus.claim("model", MODEL_FOCUS_WALL_MS)
      if (refused !== undefined) {
        return { allow: false, ...(refused as object) }
      }
      this.host?.control("status", this.statusData())
      return { allow: true }
    }
    if (phase === "after") {
      this.focus.release("model")
      this.host?.control("status", this.statusData())
      const facts = this.facts()
      return { attach: { live: { connected: facts.hostConnected, offer: facts.offer, host: facts.host ?? null, driver: facts.driverConnected } } }
    }
    return { allow: false, code: "guard_request_invalid", message: "phase must be before or after" }
  }

  hostConnected(): boolean {
    return this.host !== undefined
  }

  /** The CURRENT or LAST host's admitted identity — the tenancy law's
   * one fact, served on /processes so a candidate host can see whose
   * the view is before knocking. */
  hostIdentity(): string | undefined {
    return this.hostClient
  }

  /** Death disconnects: both sides learn the end and their transports
   * close; nothing of this session survives. */
  end(): void {
    if (this.closed) return
    this.closed = true
    this.host?.control("end", {})
    this.host?.close(ATTACH_ENDED, "attach ended")
    this.severDriver(ATTACH_ENDED, "attach ended")
    this.host = undefined
    this.log.info("attach ended", { process: this.process })
  }
}

export class AttachRegister {
  private readonly byProcess = new Map<ProcessId, AttachSession>()
  /** ONE token map: a token names exactly one (session, side). Two
   * sided maps once made a collision a silent capture — a program
   * declaring another live view's drive token overwrote its mapping,
   * and the later close() deleted the survivor's; one map makes two
   * sessions under one token unrepresentable. */
  private readonly byToken = new Map<string, Readonly<{ side: "host" | "drive"; session: AttachSession }>>()
  private readonly parts: AttachParts

  constructor(parts: AttachParts) {
    this.parts = parts
  }

  /** THE ONE ENTRANCE: provisions (or replaces) the one attach of a
   * process at spawn — the machine mints BOTH capabilities, so a
   * colliding or weak token is unrepresentable and the drive token
   * never exists anywhere but the register and the program's own
   * environment. Paths are RELATIVE, because the machine does not
   * know its door's address; the caller absolutizes from the
   * composition-stated door. */
  provision(head: HeadName, process: ProcessId, ask: AttachAsk): Readonly<{ path: string; drivePath: string; label: string; raise: boolean }> {
    this.close(process)
    let driveToken = this.parts.mint()
    while (this.byToken.has(driveToken)) driveToken = this.parts.mint()
    let hostToken = this.parts.mint()
    while (this.byToken.has(hostToken) || hostToken === driveToken) hostToken = this.parts.mint()
    this.parts.conceal?.("attach host token", hostToken)
    this.parts.conceal?.("attach drive token", driveToken)
    const session = new AttachSession(
      head,
      process,
      ask,
      driveToken,
      hostToken,
      this.parts.log ?? SILENT,
      () => this.parts.changed?.(head),
      this.parts.now,
      this.parts.rendezvousMs ?? DEFAULT_RENDEZVOUS_MS,
    )
    this.byProcess.set(process, session)
    this.byToken.set(session.hostToken, { side: "host", session })
    this.byToken.set(session.driveToken, { side: "drive", session })
    return { path: `/attach/${session.hostToken}`, drivePath: `/attach/${session.driveToken}`, label: ask.label, raise: ask.raise }
  }

  close(process: ProcessId): boolean {
    const session = this.byProcess.get(process)
    if (session === undefined) return false
    this.byProcess.delete(process)
    this.byToken.delete(session.hostToken)
    this.byToken.delete(session.driveToken)
    session.end()
    return true
  }

  /** §11.17: the one snapshot road for projections — the session's
   * facts by process, so /processes and the MMI region derive from
   * the same state the wires mutate. */
  sessionOf(process: ProcessId): AttachSession | undefined {
    return this.byProcess.get(process)
  }

  hostSession(token: string): AttachSession | undefined {
    const held = this.byToken.get(token)
    return held?.side === "host" ? held.session : undefined
  }

  driveSession(token: string): AttachSession | undefined {
    const held = this.byToken.get(token)
    return held?.side === "drive" ? held.session : undefined
  }
}
