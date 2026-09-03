/**
 * The wire (§8): everything a client reads and says. ZERO imports by law —
 * clients import types and consts from this file alone, so no server
 * module ever rides into a client bundle. The record IS the wire view: a
 * block travels as itself (addresses as plain strings — the client never
 * assigns). Drift against Memory's Block type is pinned by a
 * compile-time test in the server tests. Every non-2xx body is
 * { fault: { code, hint? } } — the same flat envelope the machine's own
 * faults wear.
 */

export type WireJson = null | boolean | number | string | readonly WireJson[] | { readonly [key: string]: WireJson }

/** A quote part rides with the text it quotes (the server reads the
 * source; the client never does): `text` is the quoted slice, cut at the
 * wire bound, and `length` its whole extent. */
export type WirePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: WireJson }>
  | Readonly<{ kind: "block"; block: string }>
  | Readonly<{ kind: "quote"; block: string; offset?: number; end?: number; text: string; length: number }>

export const WIRE_QUOTE_CHARS = 65_536

export type WireContent = readonly WirePart[]

export type WireCall = Readonly<{ kind: "call"; tool: string; args: WireJson }>
export type WireOutputItem = WirePart | WireCall
export type WireOutputStatus = "completed" | "incomplete" | "refused" | "watchdog"
export type WireUsage = Readonly<{
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  serviceTier?: string
}>

/** Events carry only their own facts. Register state is a graph derivation
 * and is exposed once through StateView, never copied into every body. */
export type WireBody =
  | Readonly<{ kind: "input"; content: WireContent }>
  | Readonly<{ kind: "data"; content: WireContent }>
  | Readonly<{
      kind: "output"
      status: WireOutputStatus
      items: readonly WireOutputItem[]
      reason?: "max_output" | "other"
      continuation?: WireJson
      usage?: WireUsage
    }>
  /** A paired tool result names `call` and optional bundle slot `at`.
   * A frame return omits both: its one carried child head derives the frame. */
  | Readonly<{ kind: "result"; content: WireContent; call?: string; at?: number }>
  /** a payload's descriptor: the chunk tree of its Blobs (the bytes ride GET /blob) */
  | Readonly<{ kind: "bytes"; mediaType: string; size: number; chunks: readonly Readonly<{ leaf: string; size: number }>[] }>

export type WireBlock = Readonly<{
  id: string
  parents: readonly string[]
  body: WireBody
  provenance: "model" | "processor" | "monitor" | "world" | "process"
}>

/** One immutable entry read by address. A Blob stays opaque here; payload
 * bytes have their one door at GET /blob. */
export type WireMemoryEntry =
  | Readonly<{ kind: "block"; block: WireBlock; size: number }>
  | Readonly<{ kind: "blob"; address: string; size: number }>

/** One row of the primary lineage — the memory spine's compact face.
 * The summary is the door's own one-line derivation (first words, the
 * called tool, a receipt's verdict), never the content itself; the
 * inspector reads the block whole at GET /memory. A `declaration` row
 * is a root declaration (birth or a power-on redeclaration) — the
 * spine draws it as a section boundary. */
export type LineageRow = Readonly<{
  address: string
  kind: "input" | "output" | "result" | "data" | "bytes"
  provenance: WireBlock["provenance"]
  summary: string
  /** an output's status; non-completed values are terminal */
  status?: WireOutputStatus
  /** the first called tool of an output, when one is called */
  tool?: string
  declaration?: boolean
}>

/** One page of the spine, newest first: `rows[0]` is the `from` block
 * and each next row is the prior block on the primary-parent walk;
 * `next` names the older continuation, absent at genesis. */
export type LineagePage = Readonly<{ rows: readonly LineageRow[]; next?: string }>

/** The register file as the processor names it (research/processor-foundation §6):
 * `head` — the chain's tip, the one register whose write commits a step;
 * `base` — the window's cursor; `tag` — the computation's identity, the
 * genesis block its system text lives in; `frame` — the call record under
 * a closed call, absent at the top; `tools` — the step's permissions.
 * `bindings` are the label subset of the compiler's exact designation table;
 * optional `model` is outside presentation state. */
export type StateView = Readonly<{
  bindings: Readonly<{ [name: string]: string }>
  config: Readonly<{ head?: string; base?: string; tag?: string; frame?: string; tools?: readonly string[] }>
}>

/** One row of THE FRAME FOREST as the operator sees it:
 * the top (the register file's own chain — no `frame`), and every closed
 * call the lineage holds: `frame` is the frame entry from which the child's
 * register state is derived, `system` the address of its system block,
 * `state` where it stands — `current` is alive (driving or wakeable;
 * nothing suspends under the uniform form), `returned` has produced its
 * value. Folded from memory with the page, a derivation, never a report. */
export type FrameRow = Readonly<{
  /** the call record — absent for the top frame */
  frame?: string
  /** the system it runs under — the call's `system` address */
  system?: string
  state: "current" | "returned"
}>

/** One line's spend since its contract — the accounting fold's face. */
export type ResourceSpend = Readonly<{
  steps: number
  tokens: Readonly<{ input: number; cachedInput: number; cacheWrite: number; output: number; reasoning: number; total: number }>
  acts: number
  bytes: number
  /** the declaration (or frame entry) the count runs from */
  contract: string
}>

/** THE RESOURCE PAGE (§12): the declared table, the standing contract's
 * spend, the cost the declared price row derives, and each live frame's
 * own spend — all folded from the record with the page, never a counter. */
export type ResourcePage = Readonly<{
  /** the declared walls and ceilings by name; an absent name is no wall */
  declared: Readonly<Record<string, number>>
  spent: ResourceSpend
  /** USD by the declared price row; absent when the row states no price */
  cost?: Readonly<{ usd: number; basis: "list" }>
  frames: readonly Readonly<{ frame: string; head: string; spent: ResourceSpend }>[]
  /** whether the operator may redeclare the table (POST /resources) */
  declare: boolean
}>

export type TracePage = Readonly<{
  model: string
  /** the resource table and spend — absent only when the register file is invalid */
  resources?: ResourcePage
  /** The catalog the operator may move the machine onto (POST /model);
   * empty when the assembly is fixed. */
  models: readonly string[]
  /** Whether the operator may bind a Tree under a label in the namespace
   * (POST /install); false when the seed is fixed. */
  install: boolean
  /** Stable nominal identity of the host installation (§11), persisted with
   * its directory but absent from content-addressed Memory. A different value
   * means the client must drop references to the former installation. */
  machineId: string
  /** The selected complete availability domain (§11). It may change while
   * machineId stays stable, and a client must then drop addresses from the
   * former epoch even when the new genesis has an equal content hash. */
  epoch: string
  status: "open" | "closed"
  /** The chain's tip; absent until the first output starts the chain. */
  tip?: string
  /** THE OBSERVED TRACE: trace-bearing records in parent-before-child order
   * from the durable head plus every live fork head. Before join, sibling
   * branches are separate roots over their common request; after join the
   * durable result spine alone reaches the same child values. Stored data
   * stays off the page — load one entry by address through GET /memory. */
  trace: readonly WireBlock[]
  /** Addresses of inputs delivered but not yet drawn into the trace. */
  queue: readonly string[]
  /** Activity derived from committed memory and the current world request. */
  busy: boolean
  state: StateView
  /** THE FRAME FOREST: the top and every closed call the observed trace
   * holds, folded at the same moment as the page. A frame address determines
   * the child's registers through the graph fold; it is not a stored register
   * snapshot. Parallel fork leaves may all be current while `tip` remains the
   * durable parent request. */
  frames: readonly FrameRow[]
  /** The translation table read backwards — addr2line for the eye: the
   * name of every address a binding or a walked manifest names. A client
   * labels the addresses it draws and falls back to the short hash. A name
   * is never a transport URL; drawing still requires the output's typed edge
   * and one served descriptor. */
  names: Readonly<{ [address: string]: string }>
  /** The presentable values the trace's direct typed edges reference: Payload descriptors
   * and Tree roots. Bytes stay behind GET /blob; descendants are read lazily
   * through GET /memory, so this remains an aperture rather than a mirror. */
  descriptors: readonly WireBlock[]
  /** Every live process view standing at this read — the registry's
   * projection, re-read whole on every page; never a state channel. */
  views: readonly ViewRow[]
}>

/** THE SIGHT (GET /compile): what a context sees when it next runs —
 * the compiler's own Context served as it is (§12.3: byte-identical, so
 * a client never approximates it — that would be a second truth). Bare,
 * the register file's own context; ?process=<address|name>, a saved
 * process context over the same chain. Each message wears { role, content } in
 * the canonical vocabulary; the system region leads. */
export type SightSystem = Readonly<{
  address: string
  content: WireContent
}>

export type SightMessage = Readonly<{
  address: string
  role: "user" | "assistant" | "tool"
  content: WireContent
}>

export type SightPage = Readonly<{
  system: SightSystem
  messages: readonly SightMessage[]
  tools?: readonly string[]
}>

/** The door's cap on one act's report, in JSON characters. */
export const VIEW_EVENT_CAP = 64 * 1024

/** §13: the grants inside a model-authored page's sandbox — ONE list,
 * rendered twice: the door's CSP `sandbox` directive and the glass
 * frame's `sandbox` attribute are the same wall, and a wall with two
 * spellings is two walls. `allow-same-origin` is NEVER here: the opaque
 * origin IS the wall — a model-authored page never calls the machine's
 * doors as the trusted glass (the origin gate refuses "null"). */
export const SANDBOX_GRANTS = "allow-scripts allow-forms allow-modals allow-popups allow-downloads"

/** The door-side rendering of the same wall: executable bytes execute on
 * an OPAQUE origin at every door that serves them, whatever tab or frame
 * hosts them. No connect-src fence: a page reaches the network as a
 * program does — containment is one law at the outer boundary, and the
 * machine's own doors are defended by the origin gate, not by the page's
 * CSP: on its own origin the opaque frame reaches `/view/` (its labels)
 * and `/route/` (a process API) alone, and the prelude names every door
 * it asks outside that reach (`page_door`). */
export const EXECUTABLE_WALL = `sandbox ${SANDBOX_GRANTS}`

/** A media type's bare essence — the one spelling of "drop the
 * parameters, lowercase" every wire-side classifier reads through. */
export const mediaEssence = (mediaType: string): string => (mediaType.split(";")[0] ?? "").trim().toLowerCase()

/** The media types a browser executes as a document. */
export const executableType = (mediaType: string): boolean => {
  const bare = mediaEssence(mediaType)
  return bare === "text/html" || bare === "application/xhtml+xml" || bare === "image/svg+xml"
}

/** A LIVE PROCESS VIEW: process authority projected, never memory, and
 * a dead process's view is already gone. Two faces, told apart by
 * `kind`: a `route` face is a program's own site reached through Berry's
 * process-owned reverse route; a `pane` face is a real browser guest
 * the desktop shell renders natively, provisioned at the spawn and
 * driven through the machine's opaque byte relay (`/attach`). Direct
 * input on either face goes straight to the application and BYPASSES
 * the record by design. */
export type ViewRow = Readonly<{ process: string; title: string; raise: boolean }> &
  (Readonly<{ kind: "route" }> | Readonly<{ kind: "pane" }>)

/** The routed live-view frame's grants: Berry resolves document navigation
 * onto a route-dedicated origin, and the iframe makes even that origin opaque.
 * Callers name a nature, never assemble grants. */
export const LIVE_VIEW_GRANTS = SANDBOX_GRANTS

/** THE APPEARANCE HAND-IN: the glass posts its resolved appearance into
 * a presented page — a theme and gated `--host-*` custom properties on
 * the page root — plus the page's own view identity and the fold of its
 * landed events, so a re-mounted page can restore what its acts
 * recorded. The page's prelude applies theme and tokens; the rest is
 * the page's to read. A page with its own committed art direction
 * simply leaves `--host-*` out. */
export const HOST_TOKEN_PREFIX = "--host-"
export type HostAppearance = Readonly<{
  host: Readonly<{
    theme: "light" | "dark"
    tokens: Readonly<{ [name: string]: string }>
    view?: Readonly<{ source: string; slot: number }>
    events?: readonly WireJson[]
  }>
}>

/** The byte form of a closed memory graph. */
export const BUNDLE_TYPE = "application/x-berry-bundle"

/** The bundle import receipt: every entry committed, in closure order. */
export type BundleReceipt = Readonly<{ committed: readonly string[]; roots: readonly string[] }>

/** The blob endpoint's receipt: the payload's Blobs stand on the blob
 * store, the descriptor in memory — reference the descriptor from an input. */
export type BlobReceipt = Readonly<{ descriptor: string; mediaType: string; size: number }>

/** The peer door's receipt (§12): the admitted message's address, and
 * whether the record already held the word (a replayed delivery). */
export type PeerReceipt = Readonly<{ ok: true; message: string; already?: boolean }>

export type WireFault = Readonly<{ fault: Readonly<{ code: string; hint?: string }> }>

/** THE STREAM ENDPOINT (GET /stream, server-sent events): the cycle in
 * flight, watched — the pass's start (the request on the wire, no token
 * yet), the model's words as they form, the volume of its reasoning while
 * no words come, the stream's end or cut. Provisional by definition: a reader draws it and REPLACES it with the committed record the memory
 * notification brings; nothing of it is truth — what memory sees (the
 * queue, a trap under its running handlers) the page carries. `turn` is
 * the chain's tip the cycle stands on — absent on an empty chain. */
export type WireStreamEvent =
  | Readonly<{ kind: "start"; turn?: string }>
  | Readonly<{ kind: "delta"; turn?: string; text: string }>
  | Readonly<{ kind: "reasoning"; turn?: string; chars: number }>
  | Readonly<{ kind: "call"; turn?: string; name: string; chars: number }>
  | Readonly<{ kind: "done"; turn?: string }>
  | Readonly<{ kind: "abort"; turn?: string }>

/** Notifications are invalidations, not state: memory names the changed head;
 * activity says the live lease changed and carries no mirror of it. Both cause
 * clients to re-read; the heartbeat only proves the wire lives. */
export type Notification =
  | Readonly<{ kind: "memory"; head: string }>
  | Readonly<{ kind: "activity" }>
  | Readonly<{ kind: "heartbeat" }>

export const wireCalls = (items: readonly WireOutputItem[]): readonly WireCall[] =>
  items.filter((item): item is WireCall => item.kind === "call")
export const wireContent = (items: readonly WireOutputItem[]): WireContent =>
  items.filter((item): item is WirePart => item.kind !== "call")

export const HEARTBEAT_MS = 25000
/** Silence past this = a torn wire: tear down and reconnect. */
export const HEARTBEAT_TIMEOUT_MS = 90000
