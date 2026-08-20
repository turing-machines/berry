/**
 * The wire (§8): everything a client reads and says. ZERO imports by law —
 * clients import types and consts from this file alone, so no server
 * module ever rides into a client bundle. The record IS the wire view: a
 * block travels as itself (addresses as plain strings — the client never
 * mints). Drift against the tape's own Block type is pinned by a
 * compile-time witness in the server tests. Every non-2xx body is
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
}>

export type WireBody =
  | Readonly<{ kind: "input"; content: WireContent }>
  | Readonly<{ kind: "data"; content: WireContent }>
  | Readonly<{ kind: "output"; completion: WireCompletion }>
  | Readonly<{ kind: "result"; call: string; content: WireContent }>
  | Readonly<{ kind: "bytes"; blob: string; mediaType: string; size: number }>

export type WireBlock = Readonly<{
  id: string
  parents: readonly string[]
  body: WireBody
  provenance: "model" | "processor" | "monitor" | "world" | "process"
}>

/** The machine's register file (§5): the processor's own state — pins,
 * mask and bindings, projected as plain strings. */
export type StateView = Readonly<{
  bindings: Readonly<{ [name: string]: string }>
  config: Readonly<{ system?: string; model?: string; after?: string; tools?: readonly string[] }>
}>

export type TracePage = Readonly<{
  model: string
  status: "open" | "closed"
  /** The chain's edge; absent until the first output starts the chain. */
  tip?: string
  /** Every trace-bearing block, in tape order (standing data stays off
   * the page — load it by address through the closure door). */
  trace: readonly WireBlock[]
  /** Addresses of inputs delivered but not yet drawn into the trace. */
  queue: readonly string[]
  /** Busyness seen from the tape, not a register: queued inputs, an
   * unanswered continuation, or a trap standing under its running
   * handler — a cycle is in flight and the stop can reach it. */
  debt: boolean
  state: StateView
  /** The bytes descriptors the trace's parts reference — served with the
   * page so the feed can DRAW an attachment (kind, size) without a
   * second fetch; the payloads themselves stay behind GET /blob. */
  descriptors: readonly WireBlock[]
}>

/** A record before the tape mints its identity — the landing form: the
 * block minus its id, the same law the tape's own Draft spells. */
export type WireDraft = Omit<WireBlock, "id">

/** A closure read back: the reach of one root, in tape order. */
export type ClosurePage = Readonly<{ root: string; records: readonly WireBlock[] }>

/** The blob door's receipt (§3): the payload stands on the plane, the
 * descriptor on the tape — reference the descriptor from an input. */
export type BlobReceipt = Readonly<{ descriptor: string; blob: string; mediaType: string; size: number }>

export type WireFault = Readonly<{ fault: Readonly<{ code: string; hint?: string }> }>

/** Notices carry no payload data — a tape notice says "the tape moved,
 * re-read your doors"; the beat proves the wire lives. */
export type Notice =
  | Readonly<{ kind: "tape"; tip: string }>
  | Readonly<{ kind: "fault"; code: string; hint?: string }>
  | Readonly<{ kind: "beat" }>

export const BEAT_MS = 25000
/** Silence past this = a torn wire: tear down and reconnect. */
export const SILENCE_MS = 90000
