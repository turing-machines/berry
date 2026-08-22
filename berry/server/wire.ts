/**
 * The wire (§8): everything a client reads and says. ZERO imports by law —
 * clients import types and consts from this file alone, so no server
 * module ever rides into a client bundle. The record IS the wire view: a
 * block travels as itself (addresses as plain strings — the client never
 * assigns). Drift against the tape's own Block type is pinned by a
 * compile-time test in the server tests. Every non-2xx body is
 * { fault: { code, hint? } } — the same flat envelope the machine's own
 * faults wear.
 */

export type WireJson = null | boolean | number | string | readonly WireJson[] | { readonly [key: string]: WireJson }

export type WirePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: WireJson }>
  | Readonly<{ kind: "block"; block: string }>

export type WireContent = readonly WirePart[]

export type WireCompletion = Readonly<{
  stop: "halt" | "trap" | "watchdog" | "policy"
  content: WireContent
  call?: Readonly<{ tool: string; args: WireJson }>
  /** The BUNDLE: several requests issued in one turn; arity one keeps
   * the `call` notation. */
  calls?: readonly Readonly<{ tool: string; args: WireJson }>[]
}>

/** The one reader of a completion's service requests — the tape's own law
 * (tape/block.ts callsOf) restated for the sealed wire: single `call` and
 * bundle `calls` meet here; no client branches on the notation. */
export const callsOf = (completion: WireCompletion): readonly Readonly<{ tool: string; args: WireJson }>[] =>
  completion.calls ?? (completion.call === undefined ? [] : [completion.call])

/** `tag` names the computation a record belongs to (the processor's tag
 * register); an output carries the registers after its step (`base`, and
 * `frame` under a closed call). */
export type WireBody =
  | Readonly<{ kind: "input"; content: WireContent; tag: string }>
  | Readonly<{ kind: "data"; content: WireContent }>
  | Readonly<{ kind: "output"; completion: WireCompletion; tag: string; base: string; frame?: string }>
  /** `at` names the answered slot of a bundle (absent = 0). */
  | Readonly<{ kind: "result"; call: string; content: WireContent; at?: number; tag: string }>
  /** a payload's descriptor: the chunk tree of its leaves (the bytes ride GET /blob) */
  | Readonly<{ kind: "bytes"; mediaType: string; size: number; chunks: readonly Readonly<{ leaf: string; size: number }>[] }>

export type WireBlock = Readonly<{
  id: string
  parents: readonly string[]
  body: WireBody
  provenance: "model" | "processor" | "monitor" | "world" | "process"
}>

/** The register file as the processor names it (research/processor-foundation §6):
 * `head` — the chain's tip, the one register whose write commits a step;
 * `base` — the window's cursor; `tag` — the computation's identity, the
 * genesis block its system text lives in; `frame` — the call record under
 * a closed call, absent at the top; `tools` — the step's permissions. A
 * pinned `model` and the `bindings` are the monitor's (absent until it stands). */
export type StateView = Readonly<{
  bindings: Readonly<{ [name: string]: string }>
  config: Readonly<{ head?: string; base?: string; tag?: string; frame?: string; model?: string; tools?: readonly string[] }>
}>

/** One row of the process table (§13) — a context's FRAME as the
 * operator sees it (the monitor's Frame entity, serialized): the current
 * one (the register file's own — no image), each standing
 * image with its declaration and mail, a returned idler. Folded by the
 * monitor off the tape, served with the page — a derivation, never a
 * report. Until the monitor stands over the processor the table is
 * EMPTY: the page carries no rows and no boundaries. */
export type ProcessRow = Readonly<{
  /** the saved process record — absent for the current context, whose image is the register file */
  image?: string
  /** the spawn call this context was spawned to serve (a switch or an attach); absent for a base context */
  spawn?: string
  /** the declaration it runs on */
  system?: string
  /** "running" is an attached thread live beside the current context (§13, the dispatcher) */
  state: "current" | "running" | "suspended" | "returned"
  mail: number
}>

export type TracePage = Readonly<{
  model: string
  /** The record LINE this page belongs to (§5.13): the machine's own
   * identity, assigned at first power-on and dying with its directory — a
   * DIFFERENT line means the machine was reset, and a client drops
   * everything that references the dead one. */
  machineId: string
  status: "open" | "closed"
  /** The chain's tip; absent until the first output starts the chain. */
  tip?: string
  /** Every trace-bearing block, in tape order (stored data stays off
   * the page — load it by address through the closure endpoint). */
  trace: readonly WireBlock[]
  /** Addresses of inputs delivered but not yet drawn into the trace. */
  queue: readonly string[]
  /** Busyness seen from the tape, not a register: queued inputs, an
   * unanswered continuation, or a trap standing under its running
   * handler — a cycle is in flight and the stop can reach it. */
  busy: boolean
  state: StateView
  /** The process table (§13): folded at the same moment as the rest of
   * the page, so the table, the registers and the trace are one coherent
   * frame at one tip — a second endpoint would race the page. */
  processes: readonly ProcessRow[]
  /** The translation table read backwards — addr2line for the eye: the
   * name of every address a binding or a walked manifest names. A client
   * labels the addresses it draws and falls back to the short hash. */
  names: Readonly<{ [address: string]: string }>
  /** The context boundaries (§13) — what a view filters by (MVC: many
   * views, one model): each boundary block names the context entered
   * there. A RESULT boundary speaks for the blocks after it (the pair is
   * the seam); an INPUT boundary speaks from its own block on (the
   * return's input is the restored context's first sight). */
  boundaries: Readonly<{ [blockId: string]: Pick<ProcessRow, "spawn" | "system"> }>
  /** The bytes descriptors the trace's parts reference — served with the
   * page so the feed can DRAW an attachment (kind, size) without a
   * second fetch; the payloads themselves stay behind GET /blob. */
  descriptors: readonly WireBlock[]
}>

/** THE SIGHT (GET /compile): what a context sees when it next runs —
 * the compiler's own Context served as it is (§12.3: byte-identical, so
 * a client never approximates it — that would be a second truth). Bare,
 * the register file's own context; ?process=<address|name>, a saved
 * image's over the same chain. Each message wears { role, content } in
 * the canonical vocabulary; the system region leads. */
export type SightPage = Readonly<{
  system: readonly WireJson[]
  messages: readonly WireJson[]
  tools?: readonly string[]
}>

/** A record before the tape assigns its identity — the draft form: the
 * block minus its id, the same law the tape's own Draft writes. */
export type WireDraft = Omit<WireBlock, "id">

/** The closure's one byte form (tape/bundle.ts): record lines in
 * commit order, an empty line, then payloads each led by its address
 * line — the body of POST /closure and the answer of GET /closure alike. */
export const BUNDLE_TYPE = "application/x-berry-bundle"

/** The record region of a bundle read as text — what a client needs of a
 * stored tree (the closure read back ends at its ROOT: the reach in
 * tape order commits roots last). Payload bytes, if any, follow the empty
 * line and are not records. */
export const recordsOfBundle = (text: string): readonly WireDraft[] => {
  const end = text.indexOf("\n\n")
  const region = end === -1 ? text : text.slice(0, end)
  return region
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as WireDraft)
}

/** The mail a relay holds for one machine (§8, the symmetric link): each
 * message a bundle on the blob store, left by a known key — the recipient
 * pulls the bundle by its descriptor and streams it into its own endpoint. */
export type MailPage = Readonly<{ to: string; mail: readonly Readonly<{ id: string; from: string; bundle: string; size: number }>[] }>

/** The blob endpoint's receipt: the payload's leaves stand on the blob
 * store, the descriptor on the tape — reference the descriptor from an input. */
export type BlobReceipt = Readonly<{ descriptor: string; mediaType: string; size: number }>

export type WireFault = Readonly<{ fault: Readonly<{ code: string; hint?: string }> }>

/** THE STREAM ENDPOINT (GET /stream, server-sent events): the cycle in
 * flight, watched — the pass's start (the request on the wire, no token
 * yet), the model's words as they form, the volume of its reasoning while
 * no words come, the stream's end or cut, and the loop's word when a pass
 * could not run (a carrier backoff, an interrupt). Provisional by
 * definition: a reader draws it and REPLACES it with the record the tape
 * notification brings; nothing of it is truth — what the tape sees (the
 * queue, a trap under its running handlers) the page carries. `turn` is
 * the chain's tip the cycle stands on — absent on an empty chain. */
export type WireStreamEvent =
  | Readonly<{ kind: "start"; turn?: string }>
  | Readonly<{ kind: "delta"; turn?: string; text: string }>
  | Readonly<{ kind: "reasoning"; turn?: string; chars: number }>
  | Readonly<{ kind: "done"; turn?: string }>
  | Readonly<{ kind: "abort"; turn?: string }>
  | Readonly<{ kind: "fault"; turn?: string; fault: string; detail: Readonly<{ [key: string]: WireJson }> }>

/** Notifications carry no payload data — a tape notification says "the tape moved,
 * re-read your endpoints"; the heartbeat proves the wire lives. */
export type Notification =
  | Readonly<{ kind: "tape"; tip: string }>
  | Readonly<{ kind: "heartbeat" }>

/** The one extension → media type table: the endpoint serving a stored
 * file by path and the client drawing a path the model wrote must
 * agree on what a name means — one statement, both worlds. */
export const MEDIA_TYPES: Readonly<{ [ext: string]: string }> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  json: "application/json",
  csv: "text/csv; charset=utf-8",
  html: "text/html; charset=utf-8",
}

export const mediaTypeOfPath = (path: string): string => MEDIA_TYPES[(path.split(".").pop() ?? "").toLowerCase()] ?? "application/octet-stream"

export const HEARTBEAT_MS = 25000
/** Silence past this = a torn wire: tear down and reconnect. */
export const HEARTBEAT_TIMEOUT_MS = 90000
