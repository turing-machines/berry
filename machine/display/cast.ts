import type { HeadName, ProcessId } from "../../core/names.ts"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import type { Log } from "../../ports/log.ts"
import { SILENT } from "../../ports/log.ts"
import { Focus, MODEL_FOCUS_WALL_MS, USER_FOCUS_TTL_MS } from "./focus.ts"

/**
 * The cast relay (§12): the machine-hosted road of a VIEW. A program
 * that rasterizes its own interface (a browser, any GL/D3D renderer
 * behind an adapter) declares `{"view": {"cast": <feed token>, ...}}`
 * and FEEDS finished frames; the machine relays them to the human and
 * routes the human's input back — frames and input never become
 * records. The machine owns what is generic about the road: the
 * single geometry (drifted frames discarded, never scaled, the owned
 * geometry re-taught), presence (who watches, from live connections),
 * the presentation proof (only an acknowledged frame newer than the
 * mutation is `presented`), and — through the per-view Focus — the
 * guard verdicts any dispatch plumbing asks for.
 *
 * Market canon rendered here: survivors ship pixels, not drawing
 * commands (the X11/GLX/SPICE/RemoteFX graves); flow control is
 * receiver-paced and latest-wins; geometry is viewer-driven
 * resize-the-source; visibility is evidence, never a claim.
 *
 * State is EPHEMERAL, beside the process registry: a cast dies with
 * its process; a machine restart holds none — the revived program
 * declares again.
 */

const DEFAULT_GEOMETRY = { width: 1280, height: 800 }
const PROOF_WAIT_MS = 1500
/** The presentation race's re-check pace — named, like every pace. */
const PROOF_TICK_MS = 50
const MISMATCH_NOTE_MS = 2000

const MOUSE_TYPES = new Set(["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"])
const KEY_TYPES = new Set(["keyDown", "keyUp", "char"])
const MOUSE_BUTTONS = new Set(["none", "left", "middle", "right", "back", "forward"])

export type CastSink = (event: string, data: JsonValue) => void

export type CastParts = Readonly<{
  /** Capability minting is composition's randomness, handed in. */
  mint: () => string
  /** §19.3/§10.14: the machine's ONE time sense is supplied, never
   * ambient — a `= Date.now` default here left production on a second
   * clock the witnesses never saw. */
  now: () => number
  /** §11.16 at the relay: composition's record-plane redactor learns
   * every live token the moment it exists — a workspace program that reads
   * /processes and prints it must land a mask, never the capability
   * (a live curl put a host wire's token on the append-only record). */
  conceal?: (name: string, token: string) => void
  log?: Log
}>

export type CastDeclaration = Readonly<{ feed: string; title: string; raise: boolean }>

/** Structural admission of a cast-road view declaration — one reader
 * shared by the manager and every witness. The `cast` field carries
 * the FEED TOKEN: the program's capability to feed this view. */
export const readCastContent = (declared: JsonValue): CastDeclaration | Readonly<{ refused: string; expected: string }> => {
  if (!isJsonObject(declared) || typeof declared["cast"] !== "string" || typeof declared["title"] !== "string") {
    return { refused: "cast_invalid", expected: '{ cast: string, title: string, raise?: boolean }' }
  }
  if (declared["cast"].length < 16 || declared["cast"].length > 128) {
    return { refused: "cast_feed_weak", expected: "an unguessable feed token of 16..128 characters — it is the program's capability to feed this view" }
  }
  return { feed: declared["cast"], title: declared["title"].slice(0, 80), raise: declared["raise"] === true }
}

/** One validated human input event — read charitably, forward only
 * declared shapes; input is small and semantic (the converged wire
 * canon), never raw HID. */
export const readInputEvent = (body: JsonValue): JsonValue | undefined => {
  if (!isJsonObject(body)) return undefined
  const modifiers = Number.isSafeInteger(body["modifiers"]) && (body["modifiers"] as number) >= 0 && (body["modifiers"] as number) <= 15 ? (body["modifiers"] as number) : 0
  if (body["kind"] === "mouse" && MOUSE_TYPES.has(body["type"] as string) && Number.isFinite(body["x"]) && Number.isFinite(body["y"])) {
    return {
      kind: "mouse",
      type: body["type"] as string,
      x: Math.floor(body["x"] as number),
      y: Math.floor(body["y"] as number),
      button: MOUSE_BUTTONS.has(body["button"] as string) ? (body["button"] as string) : "none",
      buttons: Number.isSafeInteger(body["buttons"]) && (body["buttons"] as number) >= 0 ? (body["buttons"] as number) : 0,
      clickCount: Number.isSafeInteger(body["clickCount"]) && (body["clickCount"] as number) >= 0 && (body["clickCount"] as number) <= 8 ? (body["clickCount"] as number) : 0,
      deltaX: Number.isFinite(body["deltaX"]) ? Math.floor(body["deltaX"] as number) : 0,
      deltaY: Number.isFinite(body["deltaY"]) ? Math.floor(body["deltaY"] as number) : 0,
      modifiers,
    }
  }
  if (body["kind"] === "key" && KEY_TYPES.has(body["type"] as string) && typeof body["key"] === "string" && body["key"].length <= 32) {
    return {
      kind: "key",
      type: body["type"] as string,
      key: body["key"],
      code: typeof body["code"] === "string" && body["code"].length <= 32 ? body["code"] : "",
      text: typeof body["text"] === "string" && body["text"].length <= 8 ? body["text"] : "",
      modifiers,
    }
  }
  return undefined
}

export class CastSession {
  readonly head: HeadName
  readonly process: ProcessId
  readonly title: string
  readonly viewToken: string
  readonly feedToken: string
  readonly focus: Focus

  private geometry = { ...DEFAULT_GEOMETRY }
  private frameSeq = 0
  private ackSeq = 0
  private lastFrame: JsonValue | undefined
  private pendingSeq = 0
  private lastMismatchNote = 0
  private closed = false
  private readonly viewers = new Set<CastSink>()
  private readonly feeders = new Set<CastSink>()
  private readonly log: Log
  private readonly now: () => number

  constructor(head: HeadName, process: ProcessId, declaration: CastDeclaration, viewToken: string, log: Log, now: () => number) {
    this.head = head
    this.process = process
    this.title = declaration.title
    this.viewToken = viewToken
    this.feedToken = declaration.feed
    this.log = log
    this.now = now
    this.focus = new Focus(now)
  }

  private statusData(): JsonValue {
    return { holder: this.focus.holder() ?? null }
  }

  private toViewers(event: string, data: JsonValue): void {
    for (const sink of this.viewers) sink(event, data)
  }

  private toFeeders(event: string, data: JsonValue): void {
    for (const sink of this.feeders) sink(event, data)
  }

  /** The human's glass attaches: current focus state and the held
   * frame arrive at once; the feeder learns its audience (presence),
   * so it produces only while somebody watches. The LAST viewer
   * leaving releases the user's focus — a claim cannot outlive the
   * surface that carried it. */
  attachViewer(sink: CastSink): () => void {
    this.viewers.add(sink)
    sink("status", this.statusData())
    if (this.lastFrame !== undefined) sink("frame", this.lastFrame)
    this.toFeeders("viewers", { count: this.viewers.size })
    return () => {
      if (!this.viewers.delete(sink)) return
      if (this.viewers.size === 0) this.focus.release("user")
      this.toFeeders("viewers", { count: this.viewers.size })
    }
  }

  /** The program attaches its event ear: the current geometry and
   * audience arrive first, so a fresh feeder is never blind. */
  attachFeeder(sink: CastSink): () => void {
    this.feeders.add(sink)
    sink("geometry", { ...this.geometry })
    sink("viewers", { count: this.viewers.size })
    return () => {
      this.feeders.delete(sink)
    }
  }

  /** One geometry, one owner — the viewer's content box; the source is
   * resized, never the picture: a frame whose bounds drifted is
   * DISCARDED and the owned geometry re-taught to the feeder (a
   * foreign hand inside the application clearing emulation, measured
   * live). */
  /** `mediaType` keeps the road ENCODING-AGNOSTIC (any image/* the
   * feeder produces renders as itself — the viewer once hardcoded
   * jpeg, silently mis-labeling every other encoder's frames);
   * absent defaults to image/jpeg, the road's common case. */
  pushFrame(data: string, width: number, height: number, mediaType?: string): Readonly<{ accepted: boolean; geometry: JsonValue }> {
    if (width !== this.geometry.width || height !== this.geometry.height) {
      const at = this.now()
      if (at - this.lastMismatchNote > MISMATCH_NOTE_MS) {
        this.lastMismatchNote = at
        this.log.warn("cast frame discarded: geometry mismatch", { got: `${width}x${height}`, want: `${this.geometry.width}x${this.geometry.height}` })
      }
      this.toFeeders("geometry", { ...this.geometry })
      return { accepted: false, geometry: { ...this.geometry } }
    }
    this.frameSeq += 1
    this.lastFrame = { seq: this.frameSeq, data, width, height, mediaType: mediaType ?? "image/jpeg" }
    this.toViewers("frame", this.lastFrame)
    return { accepted: true, geometry: { ...this.geometry } }
  }

  setGeometry(width: number, height: number): boolean {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) return false
    this.geometry = { width, height }
    this.toFeeders("geometry", { ...this.geometry })
    return true
  }

  /** §12.11 split: a focused viewer's heartbeat is PRESENCE — it only
   * RENEWS a claim real input created (the input road below claims);
   * blur releases at once; either way the hold is a deadline and
   * silence releases. A page that merely gained window focus on open
   * once held the model off with no human hand near it — presence
   * creating claims was that class's root. A heartbeat while the
   * model holds is inert — an operator never unseats the other. */
  userFocus(kind: "present" | "release"): JsonValue {
    if (kind === "present") this.focus.refresh("user", USER_FOCUS_TTL_MS)
    else this.focus.release("user")
    return this.statusData()
  }

  /** §12.12: presence as the snapshot fact — somebody's glass holds
   * the frame stream open right now. */
  watching(): boolean {
    return this.viewers.size > 0
  }

  ack(seq: number): void {
    if (Number.isSafeInteger(seq) && seq > this.ackSeq && seq <= this.frameSeq) this.ackSeq = seq
  }

  /** Human input: refused while the model holds focus (the symmetry —
   * late input never crosses a half-finished operation); a real
   * interaction claims the user's focus, a hover never does; the
   * event crosses to the feeder and NEVER becomes record content. */
  input(body: JsonValue): Readonly<{ status: number; body: JsonValue }> {
    const heldElsewhere = this.focus.refusalFor("user")
    if (heldElsewhere !== undefined) return { status: 409, body: heldElsewhere }
    const event = readInputEvent(body)
    if (event === undefined) return { status: 400, body: { error: "unrecognized input event" } }
    if (this.feeders.size === 0) return { status: 502, body: { error: "the program is not listening for input" } }
    if (!(isJsonObject(event) && event["kind"] === "mouse" && event["type"] === "mouseMoved")) {
      this.focus.claim("user", USER_FOCUS_TTL_MS)
      this.toViewers("status", this.statusData())
    }
    this.toFeeders("input", event)
    return { status: 200, body: {} }
  }

  /** The guard seam's verdicts, derived from the one focus variable.
   * `before` claims the model's turn (held through observation and
   * presentation proof); `after` releases it and answers the proof:
   * only a viewer's acknowledgment of a frame numbered PAST the
   * mutation supports "the user saw it". */
  async guard(phase: JsonValue): Promise<JsonValue> {
    if (phase === "before") {
      const refused = this.focus.claim("model", MODEL_FOCUS_WALL_MS)
      if (refused !== undefined) {
        return { allow: false, ...(refused as object) }
      }
      this.pendingSeq = this.frameSeq
      this.toViewers("status", this.statusData())
      return { allow: true }
    }
    if (phase === "after") {
      this.focus.release("model")
      this.toViewers("status", this.statusData())
      const deadline = this.now() + PROOF_WAIT_MS
      while (this.viewers.size > 0 && this.ackSeq <= this.pendingSeq && this.now() < deadline && !this.closed) {
        await new Promise((resolveTick) => setTimeout(resolveTick, PROOF_TICK_MS))
      }
      const frame = this.ackSeq > this.pendingSeq ? "presented" : this.frameSeq > this.pendingSeq ? "available" : "pending"
      return { attach: { live: { connected: this.viewers.size > 0, frame } } }
    }
    return { allow: false, code: "guard_request_invalid", message: "phase must be before or after" }
  }

  /** Death disconnects: both audiences learn the end and the transport
   * closes their streams; nothing of this session survives. */
  end(): void {
    this.closed = true
    this.toViewers("end", {})
    this.toFeeders("end", {})
    this.viewers.clear()
    this.feeders.clear()
  }
}

export class CastRegister {
  private readonly byProcess = new Map<ProcessId, CastSession>()
  /** ONE token map: a token names exactly one (session, side). Two
   * sided maps once made a collision a silent capture — a program
   * declaring another live cast's feed token overwrote its mapping,
   * and the later close() deleted the survivor's; one map makes two
   * sessions under one token unrepresentable. */
  private readonly byToken = new Map<string, Readonly<{ side: "view" | "feed"; session: CastSession }>>()
  private readonly parts: CastParts

  constructor(parts: CastParts) {
    this.parts = parts
  }

  /** Opens (or replaces) the one cast of a process. A feed token
   * another live session already holds — either side — refuses BEFORE
   * anything closes, so a refused declaration changes nothing. Returns
   * the machine-hosted viewer path the live registry will carry —
   * RELATIVE, because the machine does not know its door's address;
   * the door absolutizes when serving. */
  open(
    head: HeadName,
    process: ProcessId,
    declaration: CastDeclaration,
  ): Readonly<{ path: string; title: string; raise: boolean }> | Readonly<{ refused: string; expected: string }> {
    const held = this.byToken.get(declaration.feed)
    if (held !== undefined && held.session.process !== process) {
      return { refused: "cast_feed_taken", expected: "a token no other live view holds — mint a fresh unguessable one" }
    }
    this.close(process)
    let viewToken = this.parts.mint()
    while (this.byToken.has(viewToken) || viewToken === declaration.feed) viewToken = this.parts.mint()
    this.parts.conceal?.("cast view token", viewToken)
    this.parts.conceal?.("cast feed token", declaration.feed)
    const session = new CastSession(head, process, declaration, viewToken, this.parts.log ?? SILENT, this.parts.now)
    this.byProcess.set(process, session)
    this.byToken.set(session.viewToken, { side: "view", session })
    this.byToken.set(session.feedToken, { side: "feed", session })
    return { path: `/cast/${session.viewToken}/`, title: session.title, raise: declaration.raise }
  }

  close(process: ProcessId): boolean {
    const session = this.byProcess.get(process)
    if (session === undefined) return false
    this.byProcess.delete(process)
    this.byToken.delete(session.viewToken)
    this.byToken.delete(session.feedToken)
    session.end()
    return true
  }

  /** §11.17: the one snapshot road for projections — the session's
   * facts by process, so /processes and the MMI region derive from
   * the same state the streams mutate. */
  sessionOf(process: ProcessId): CastSession | undefined {
    return this.byProcess.get(process)
  }

  viewSession(token: string): CastSession | undefined {
    const held = this.byToken.get(token)
    return held?.side === "view" ? held.session : undefined
  }

  feedSession(token: string): CastSession | undefined {
    const held = this.byToken.get(token)
    return held?.side === "feed" ? held.session : undefined
  }
}
