/**
 * The app↔server wire contract — ONE self-contained statement of the
 * shapes server/http.ts emits and the request shapes it reads. Zero
 * imports by design: the Expo app consumes the types via `import type`
 * (erased at bundle time) and the const vocabulary at runtime, so no
 * core module (node:crypto) can enter the app bundle. Identities travel
 * as plain strings on the wire; machine/observation.ts stays the machine
 * truth and http.ts's typing against these shapes is what ties the two —
 * a drifted field fails tsc in http.ts.
 */

/** The default ports — the ONE home of each number. Composition and the
 * app fallback consume these; the indexer, walled off from every layer,
 * restates them under the pinning witness in tests/laws/dependencies.test.ts. */
export const DEFAULT_DOOR_PORT = 4400
export const DEFAULT_RECALL_PORT = 7787

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue }

/** The one charitable object reader every wire consumer shares. */
export const isObject = (value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export type Fault = Readonly<{ code: string; detail?: JsonValue }>

/** §3.4: the known provenance kinds — restated for the app (core/block.ts
 * mints them; the app must not import core at runtime). */
export const PROVENANCE_MACHINE = "machine"
export const PROVENANCE_MODEL = "model"
export const PROVENANCE_PROCESS = "process"
export const PROVENANCE_ADAPTER = "adapter"

/** §3.1: the initial block types as they appear on the wire. */
export const BLOCK_MESSAGE = "message"
export const BLOCK_BLOB = "blob"
export const BLOCK_PROCESS = "process"

/** §13.3: the one head-minting gesture — a settled `sys_run` call is the
 * record's own evidence a head exists, and the glass folds it into the
 * spawned head's chip. */
export const SYSTOOL_RUN = "sys_run"

/** §14.9: the settled-store result field as it appears on the wire —
 * the machine's one spelling lives in core/message.ts (STORE_FIELD);
 * the walls witness pins the two as one. */
export const RESULT_STORE = "store"

/** §3.5: the message part kinds. */
export const PART_TEXT = "text"
export const PART_JSON = "json"
export const PART_BLOCK = "block"

/** One committed block as GET /block and GET /record serve it. */
export type BlockView = Readonly<{
  id: string
  type: string
  payload: JsonValue
  provenance: Readonly<{ kind: string; data: JsonValue }>
}>

/** GET /block — the full envelope, parents included. */
export type BlockEnvelopeView = BlockView & Readonly<{ parents: readonly string[] }>

/** GET /graph — the WHOLE committed record as pages of block
 * envelopes: append-only (§5.11) makes the commit index a stable
 * cursor, `at` is that index, and `before` pages toward genesis.
 * Newest first within a page. The record view's one source — no
 * glass re-walks parents to enumerate history. */
export type GraphBlockView = BlockEnvelopeView & Readonly<{ at: number }>
export type GraphPage = Readonly<{ total: number; blocks: readonly GraphBlockView[] }>

/** GET /record — the head's VISIBLE trajectory: its first-parent
 * history back to the exclusive `window/after` boundary (§9.4, the same
 * derivation composition uses — a spawned head never shows its
 * caller's past as its own), plus every block the visible chain
 * references (deliveries resolve through `referenced`). The QUEUE rides
 * as blocks, not a count (§7.4): accepted input not yet delivered is the
 * machine's truth too — a glass that invented its own pending mirror
 * lost the user's words on reload and spun forever after a cancel. */
export type RecordPage = Readonly<{
  head: string
  status: string
  /** The served revision. A notice-driven projection acknowledges a
   * settlement only when this cursor reaches its named tip; otherwise
   * an in-flight pre-commit read could erase the streaming transient
   * and leave the old queue standing. */
  tip: string
  epoch: number
  record: readonly BlockView[]
  /** The input queue in arrival order — accepted, not yet landed;
   * a bare interrupt flushes it (§7.7). */
  queue: readonly BlockView[]
  referenced: Readonly<{ [id: string]: BlockView }>
}>

/** GET /heads. `line` is the record line's one identity (§5.13):
 * minted when the store's life begins, stable across reopen, gone
 * with a reset — the machine is the SSOT of what is shown, and the
 * glass scopes its local memory to the line so an arrangement never
 * outlives the entities it references. `model` is the head's RESOLVED
 * chat selection (§10.22) — the same resolution the pass composes. */
export type HeadEntry = Readonly<{
  name: string
  tip: string
  epoch: number
  status: string
  queued: number
  /** §10.7: the activity register's busy verdict at the read — served
   * on the index door so a client's busy mirror heals on every re-read
   * (a torn wire once left a busy dot lit over an idle machine). */
  busy: boolean
  model?: Readonly<{ provider: string; model: string }>
}>
export type HeadsPage = Readonly<{
  line: string
  heads: readonly HeadEntry[]
  /** docs/LIVE.md: the composition's admitted streaming model — the
   * fact a client's deterministic dial selects; absent when none. */
  live?: Readonly<{ provider: string; model: string; language?: string }>
}>

/** §10.22: one model card as the wire restates it — the model's own
 * facts (WHETHER, never how), every field optional with a named
 * degrade; ports/model.ts is the machine truth this mirrors. */
export type ModelCardView = Readonly<{
  modalities?: readonly string[]
  outputModalities?: readonly string[]
  contextWindow?: number
  outputLimit?: number
  live?: boolean
  reasoning?: Readonly<{
    dial?: Readonly<{ kind: "effort"; levels: readonly string[] } | { kind: "budget"; min: number; max: number } | { kind: "toggle" }>
    mandatory?: boolean
    stallFloorMs?: number
  }>
  temperature?: boolean | number
  parallelCalls?: boolean
  label?: string
}>

/** GET /models — the machine's model catalog: the union the mounted
 * adapters curate, the picker's one source. */
export type ModelEntryView = Readonly<{ provider: string; model: string; card?: ModelCardView }>
export type ModelsPage = Readonly<{ models: readonly ModelEntryView[] }>

/** POST /model — the client's model selection on a standing head:
 * writes `model/config` through the one store mechanism and fence
 * (§10.18/§10.22); `config: null` clears back to the default. The
 * answer names the now-resolved selection. */
export type ModelSelectInput = Readonly<{ head: string; config: JsonValue | null }>
export type ModelSelectAnswer = Readonly<{ head: string; model: Readonly<{ provider: string; model: string }> | null }>

/** GET /map — the head's folded MapView (§8.4), canonical key order.
 * `value` is present only when the named block has the core's one inline
 * stored-value reading; a client consumes image/application settings
 * without inventing a second block decoder. */
export type MapEntryView = Readonly<{ key: string; block: string; value?: JsonValue }>
export type MapPage = Readonly<{ head: string; entries: readonly MapEntryView[] }>

/** GET /standing?block= — the block's standing roles across heads
 * (§8.4): every store entry that NAMES it, and every standing tool
 * whose descriptor's body it is. The fact an exporter reads at the
 * moment of choosing a root: the descriptor above a body is the whole
 * tool (§5.6) — a live export once carried the bodies and left the
 * contracts home. */
export type StandingRole =
  | Readonly<{ head: string; key: string; role: "named" }>
  | Readonly<{ head: string; key: string; role: "body"; descriptor: string }>
export type StandingPage = Readonly<{ block: string; roles: readonly StandingRole[] }>

/** GET /processes — the head's LIVE processes (§10.9): the same one
 * registry lookup that feeds the PROCESSES region, so a page drawing
 * the machine sees what the model sees — each id with its program's
 * face (§11.1); the launch facts live in the record. §11.17: a
 * published live view rides beside its process — the raw address
 * serves ONLY here, for exactly the process's lifetime; the record
 * keeps a marker, and a `processes` notice invalidates this page. */
export type ProcessesPage = Readonly<{
  head: string
  processes: readonly Readonly<{
    process: string
    face: string
    /** §12.8: `transport` states how the view REACHES the eye —
     * `embed` and `cast` serve a page to frame; `attach` names a wire
     * the client CONNECTS (its `url` upgrades to the host WebSocket),
     * because the application lives client-side. Stated, never
     * inferred from the address's shape. `title` is the view's ONE
     * caption — the slot's name: an attach ask states it as `label`,
     * an embed/cast program declares its own. §12.12: the evidence
     * rides as ONE snapshot shared with the MMI region — on attach
     * the reserved `offer` (only a host stating it may host — the
     * wire adds `?client=<name>&offer=<offer>`), the sticky tenant
     * `host` (current or last; a departed host's view waits for its
     * client), and the two live connections; on cast whether a viewer
     * holds the stream open. Embed carries no evidence — the machine
     * has no presence road there, and absence is honest. `raise` is a
     * request, never proof anything was presented. */
    view?: Readonly<{
      url: string
      title: string
      raise: boolean
      transport: "embed" | "cast" | "attach"
      attach?: Readonly<{ offer: string; host?: string; hostConnected: boolean; driverConnected: boolean }>
      cast?: Readonly<{ watching: boolean }>
    }>
  }>[]
  /** docs/LIVE.md: the head's stream door — head-level, at most one:
   * a head whose resolved model streams has one byte wire. `url`
   * upgrades to the client WebSocket (binary in = the input stream,
   * binary out = item-tagged chunks, little JSON around them);
   * `connected` is the §12.12 evidence snapshot — whether a client
   * wire stands NOW, never a claim. */
  stream?: Readonly<{ url: string; label: string; connected: boolean }>
}>

/** §10.7: the activity phases the register speaks. */
export type ActivityPhase = "generating" | "reasoning" | "tool" | "retrying" | "idle"

/** §10.10: the provider's stated token usage for a pass — prompt tokens
 * in, completion tokens out, the reasoning share when detailed. */
export type Usage = Readonly<{ input: number; output: number; reasoning: number | null }>

/** GET /activity — the machine's runtime activity register (§10.7): the
 * SSOT the client mirrors, never derived from event history alone. A
 * `state` notice restates it whole, sans the streaming text — the
 * reader replaces, never merges, so no field can go stale. */
export type ActivityState = Readonly<{
  busy: boolean
  phase: ActivityPhase
  /** §10.10: live progress in tokens — the stream-side estimate; `usage`
   * below is the provider's own word once the pass ends. */
  reasoningTokens: number
  callTokens: number
  usage: Usage | null
  /** §10.13: the runtime fault still governing the head — what a
   * retrying pass climbs from, or model_stalled on a rested head. */
  fault: Fault | null
  retryDelayMs: number | null
}>

export type Activity = ActivityState & Readonly<{ text: string }>

/** §10.6 THE ONE EVENT WIRE: GET /events upgrades to a WebSocket
 * carrying every notice as one JSON text frame — the same wire for the
 * glass, the recall indexer, the attach bridge and any future
 * subsystem (WebSocket exists in the browser, React Native and Node,
 * so no consumer ever needs a polling fallback; polling the machine
 * is not a road). A notice fires ONLY when state changed; the beat
 * alone is unconditional and carries nothing. */
export const NOTICE_BEAT_MS = 25_000

/** Silence past a FEW missed beats means a torn wire — tear and
 * reconnect (the reconnect re-reads the doors). One home for the
 * window; the walled consumers (indexer, attach-host) restate it and
 * dependencies.test.ts pins the restatements, the same law as the
 * port defaults. */
export const NOTICE_SILENCE_MS = 90_000

export type Notice =
  | Readonly<{ kind: "state"; head: string; state: ActivityState }>
  | Readonly<{ kind: "delta"; head: string; text: string }>
  | Readonly<{ kind: "settled"; head: string; tip: string }>
  | Readonly<{ kind: "fault"; head: string; fault: Fault }>
  /** §11.17: the live-process register moved — re-read /processes. */
  | Readonly<{ kind: "processes"; head: string }>
  /** §5.6: the record grew OUTSIDE any head's pass (an imported
   * closure landed) — cursors re-read /graph. */
  | Readonly<{ kind: "graph" }>
  /** §7.7/§10.6: the head's record/queue truth moved OUTSIDE a
   * settlement — an enqueue, a landed teaching, an interrupt's flush.
   * Re-read /record (and /heads for the count): a glass that waits
   * for a settlement instead once showed a flushed queue aging for
   * ten minutes over an idle machine. */
  | Readonly<{ kind: "queue"; head: string }>
  /** §10.6 liveness: the door's beat, every NOTICE_BEAT_MS, carrying
   * nothing — silence past a few beats means a torn wire: tear and
   * reconnect (the reconnect re-reads the doors). NEVER a wake:
   * waking on beats is polling reborn. */
  | Readonly<{ kind: "beat" }>

/** POST /blob — what the machine now holds: the byte address, the
 * declared type and the verified size; bytes that decode as a closure
 * bundle carry that reading too (pure detection, nothing lands). */
export type UploadAnswer = Readonly<{
  blob: string
  mediaType: string
  size: number
  closure?: Readonly<{ blocks: number; roots: readonly string[] }>
}>

/** One declared attachment on a send — every field comes from the
 * upload's own answer, the name from the picked file. */
export type SendAttachment = Readonly<{ blob: string; mediaType: string; size: number; name?: string }>

/** POST /send request: the target head (absent or EMPTY reads as the
 * root head, §17 Priors), plus text and/or attachments — or a §12.2
 * page act (PageAct below) riding the same door. */
export type SendInput = Readonly<{ head?: string; text?: string; attachments?: readonly SendAttachment[] }>

/** POST /send — a page act (§12.2): the page's report returning
 * through ordinary ingress as one user message with one JSON part.
 * `page` names the source block; exactly one of `event` (the page's
 * own report) and `fault` (the frame's report of the page's death —
 * a refused origin, a script error) carries the content. */
export type PageAct = Readonly<{ page: string; event: JsonValue }> | Readonly<{ page: string; fault: JsonValue }>

/** §12.7: the grants inside a model-authored page's sandbox — ONE
 * list, rendered twice: the doors' CSP `sandbox` directive and the
 * glass frame's `sandbox` attribute are the same wall, and a wall
 * with two spellings is two walls (they once agreed only by luck).
 * `allow-same-origin` is NEVER here: the opaque origin IS the wall. */
export const PAGE_SANDBOX_GRANTS = "allow-scripts allow-forms allow-modals allow-popups allow-downloads"

/** The one spelling of "these declared bytes hold readable text" — the
 * door charsets and faces by it, the reader opens by it. Two spellings
 * once diverged in both directions (`+json`/`+xml` only at the door;
 * `x-sh`/`x-yaml`/`toml`/`sql` only in the reader). Takes the BARE
 * lowercase type, parameters already stripped. */
export const textualMediaType = (bare: string): boolean =>
  bare.startsWith("text/") ||
  bare === "application/json" ||
  bare === "application/javascript" ||
  bare === "application/typescript" ||
  bare === "application/xml" ||
  bare === "application/x-sh" ||
  bare === "application/x-yaml" ||
  bare === "application/toml" ||
  bare === "application/sql" ||
  bare === "application/x-httpd-php" ||
  bare.endsWith("+json") ||
  bare.endsWith("+xml")

/** §12.2: the appearance a hosting client hands INTO a frame —
 * one message the projection's prelude materializes as `--host-*`
 * custom properties and a `data-host-theme` attribute on the page's
 * root. The page opts in by referencing them; nothing is restyled
 * unasked. Token names are the prelude's to prefix — they travel bare
 * (`background`, `ink`, …), lowercase-kebab only. */
export const HOST_TOKEN_PREFIX = "--host-"
export type HostAppearance = Readonly<{
  host: Readonly<{ theme: "light" | "dark"; tokens: Readonly<{ [name: string]: string }> }>
}>

/** §10.8: the machine slices a statement here — a client composes
 * UNDER it or its tail vanishes from the model's ANNOUNCEMENTS
 * unstated. Mirrored from the machine's own cap and pinned by
 * dependencies.test.ts like every cross-wall restatement. */
export const ANNOUNCE_STATEMENT_CAP = 2048

/** POST /announce — a client's ephemeral self-statement (§10.8) with
 * optional structural attach offers (§12.13): opaque strings the
 * machine stores verbatim and the attach reservation matches by
 * equality; nothing here is interpreted. */
export type AnnounceInput = Readonly<{
  client: string
  statement: string
  attach?: readonly Readonly<{ offer: string; wire: string; presentation: string }>[]
}>

/** POST /send 202. */
export type SendAnswer = Readonly<{ block: string; head: string }>

/** POST /closure 200. */
export type ClosureAnswer = Readonly<{
  roots: readonly string[]
  delivered?: Readonly<{ head: string; block: string }>
}>

/** GET /closure?measure — the export's gauge (§10.6): what the bundle
 * for these roots would weigh, stated before any byte leaves. The
 * numbers are the teaching: a root on a trajectory line measures the
 * whole line. */
export type ClosureMeasure = Readonly<{ roots: readonly string[]; blocks: number; blobs: number; bytes: number }>

/** POST /run — §7.2's run gesture from a door: deterministically birth
 * a sub-agent head through the same branch machinery sys_run rides, no
 * model pass spent. THE BIRTH IS A MAP (§13.3): the child starts with
 * an EMPTY map — `map` lists its whole address space, entries
 * `{ key, value }` or a bare `"the/key"` string as the handing
 * shorthand (the caller's standing name links its own block). The
 * `system` entry is the standing declaration IN ORDER (last stands
 * closest to the conversation); `head`, `window/after` and
 * `map/checkpoint` are the machine's own and refuse. `wait: true`
 * makes rest WAIT (serve between turns); absent, rest is RETURN. */
export type RunInput = Readonly<{
  head?: string
  input: string
  name?: string
  wait?: boolean
  map?: readonly (string | Readonly<{ key: string; value: JsonValue }>)[]
}>

/** POST /run 202. */
export type RunAnswer = Readonly<{ head: string }>

/** POST /close — §6.7's one close mechanism from a door; idempotent. */
export type CloseInput = Readonly<{ head?: string }>
export type CloseAnswer = Readonly<{ head: string; status: "closed" | "already-closed" }>

/** POST /interrupt — §7.7: the user's cancel; a bare interrupt cancels
 * the whole debt and flushes the queue. */
export type InterruptInput = Readonly<{ head?: string }>
export type InterruptAnswer = Readonly<{ head: string }>

/** GET /usage — the accounting door (§10.20/§10.10): every number a
 * derived fold over pass stamps, never stored state, beside the live
 * meter reading. `unstated` counts stamped passes whose provider said
 * nothing — visible absence, never a silent zero. */
export type UsageTotalsView = Readonly<{ passes: number; unstated: number; input: number; output: number; reasoning: number }>
export type UsageBreakdownView = UsageTotalsView & Readonly<{ models: Readonly<{ [ref: string]: UsageTotalsView }> }>
export type MeterView = Readonly<{ spent: number; budget: number | null; unit: string }>
export type UsagePage = Readonly<{
  line: string
  meter: MeterView | null
  record: UsageBreakdownView
  head: Readonly<{ name: string; usage: UsageBreakdownView }>
}>

/** GET /events `?kinds=` — the subscriber narrows the wire to the
 * notice kinds its cursor actually moves on (`?kinds=processes,graph`),
 * filtered AT THE DOOR so an irrelevant notice never leaves the
 * machine. Absent means all; unknown names are inert; the beat always
 * rides (liveness is unconditional). */
export const EVENTS_KINDS_PARAM = "kinds"

/** The stream door's control vocabulary (docs/LIVE.md): one WebSocket
 * carries lifecycle frames and blind WebRTC signaling both ways —
 * these spellings are the ONE statement the server bridge and the
 * glass client both read; a vocabulary restated per side was silent
 * drift waiting. `signal` relays `{method, params}` transport-opaque;
 * unknown methods stay inert (forward-compatible signaling). */
export type StreamControlFrame =
  | Readonly<{ type: "ready"; rate: Readonly<{ input: number; output: number }>; transport?: string }>
  | Readonly<{ type: "cut"; item: string }>
  | Readonly<{ type: "end"; cause?: string; message?: string }>
  | Readonly<{ type: "signal"; method: string; params?: JsonValue }>
export const STREAM_SIGNAL_OFFER = "offer"
export const STREAM_SIGNAL_ANSWER = "answer"
export const STREAM_SIGNAL_ICE = "ice"

/** The default STUN both peer legs fall back to when composition
 * supplies no ice servers — ONE spelling of one external dependency,
 * stated here rather than smuggled per side (loopback media flows
 * without it; NAT'd remote clients need it or an operator's own). */
export const DEFAULT_STUN_URL = "stun:stun.l.google.com:19302"
