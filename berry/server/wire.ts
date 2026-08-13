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
 * Newest first within a page. The record surface's one source — no
 * glass re-walks parents to enumerate history. */
export type GraphBlockView = BlockEnvelopeView & Readonly<{ at: number }>
export type GraphPage = Readonly<{ total: number; blocks: readonly GraphBlockView[] }>

/** GET /record — the head's VISIBLE trajectory: its first-parent
 * history back to the exclusive `window/after` boundary (§9.4, the same
 * derivation composition uses — a spawned head never shows its
 * spawner's past as its own), plus every block the visible chain
 * references (deliveries resolve through `referenced`). The QUEUE rides
 * as blocks, not a count (§7.4): accepted input not yet delivered is the
 * machine's truth too — a glass that invented its own pending mirror
 * lost the user's words on reload and spun forever after a cancel. */
export type RecordPage = Readonly<{
  head: string
  status: string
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
 * outlives the entities it references. */
export type HeadEntry = Readonly<{ name: string; tip: string; epoch: number; status: string; queued: number }>
export type HeadsPage = Readonly<{ line: string; heads: readonly HeadEntry[] }>

/** GET /store — the head's folded StoreView (§8.4), identities only:
 * the machine's ONE fold served whole, canonical key order, so no
 * surface re-folds the chain. */
export type StoreEntryView = Readonly<{ key: string; block: string }>
export type StorePage = Readonly<{ head: string; entries: readonly StoreEntryView[] }>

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
 * face (§11.1); the launch facts live in the record. */
export type ProcessesPage = Readonly<{ head: string; processes: readonly Readonly<{ process: string; face: string }>[] }>

/** §10.7: the activity phases the register speaks. */
export type ActivityPhase = "generating" | "reasoning" | "tool" | "retrying" | "idle"

/** §10.10: the provider's stated token usage for a pass — prompt tokens
 * in, completion tokens out, the reasoning share when detailed. */
export type Usage = Readonly<{ input: number; output: number; reasoning: number | null }>

/** GET /activity — the machine's runtime activity register (§10.7): the
 * SSOT the surface mirrors, never derived from event history alone. A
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

/** GET /events — the observation channel notices (§10.6). */
export type Notice =
  | Readonly<{ kind: "state"; head: string; state: ActivityState }>
  | Readonly<{ kind: "delta"; head: string; text: string }>
  | Readonly<{ kind: "settled"; head: string; tip: string }>
  | Readonly<{ kind: "fault"; head: string; fault: Fault }>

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

export type SendInput = Readonly<{ text?: string; attachments?: readonly SendAttachment[] }>

/** POST /send — a screen act (§12.2): the page's report returning
 * through ordinary ingress as one user message with one JSON part.
 * `screen` names the source block; exactly one of `event` (the page's
 * own report) and `fault` (the frame's report of the page's death —
 * a refused origin, a script error) carries the content. */
export type ScreenAct = Readonly<{ screen: string; event: JsonValue }> | Readonly<{ screen: string; fault: JsonValue }>

/** §12.2/§12.5: the appearance a hosting surface hands INTO a frame —
 * one message the projection's prelude materializes as `--host-*`
 * custom properties and a `data-host-theme` attribute on the page's
 * root. The page opts in by referencing them; nothing is restyled
 * unasked. Token names are the prelude's to prefix — they travel bare
 * (`background`, `ink`, …), lowercase-kebab only. */
export const HOST_TOKEN_PREFIX = "--host-"
export type HostAppearance = Readonly<{
  host: Readonly<{ theme: "light" | "dark"; tokens: Readonly<{ [name: string]: string }> }>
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
