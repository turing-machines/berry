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
  | Readonly<{ kind: "output"; completion: WireCompletion }>
  | Readonly<{ kind: "result"; call: string; content: WireContent }>
  | Readonly<{
      kind: "boot"
      bindings: Readonly<{ [name: string]: string }>
      config: Readonly<{ system?: string; model?: string; after?: string; tools?: readonly string[] }>
    }>
  | Readonly<{ kind: "bytes"; blob: string; mediaType: string; size: number }>

export type WireBlock = Readonly<{
  id: string
  head: string
  parents: readonly string[]
  body: WireBody
  provenance: "model" | "machine" | "world" | "process"
}>

export type HeadSummary = Readonly<{
  name: string
  tip: string
  status: "open" | "closed"
  queued: number
  /** The debt (§6): the head owes a cycle — queued inputs or an unanswered
   * continuation. This is "busy" seen from the tape, not from a register. */
  debt: boolean
}>

export type HeadsPage = Readonly<{
  model: string
  heads: readonly HeadSummary[]
}>

/** The head's machine state, folded from its trace (§5): what the
 * machine knows — bindings and config, projected as plain strings. */
export type HeadStateView = Readonly<{
  bindings: Readonly<{ [name: string]: string }>
  config: Readonly<{ system?: string; model?: string; after?: string; tools?: readonly string[] }>
}>

export type TracePage = Readonly<{
  head: string
  status: "open" | "closed"
  tip: string
  /** Every block of the head, in tape order. */
  trace: readonly WireBlock[]
  /** Addresses of inputs delivered but not yet drawn into the trace. */
  queue: readonly string[]
  state: HeadStateView
}>

/** A record before the tape mints its identity — the landing form. */
export type WireDraft = Readonly<{
  head: string
  parents: readonly string[]
  body: WireBody
  provenance: "model" | "machine" | "world" | "process"
}>

/** A closure bundle to land: records in landing order, leaves before
 * roots — an edge can only point at what is already written. */
export type LandInput = Readonly<{ records: readonly WireDraft[] }>

/** A closure read back: the reach of one root, in tape order. */
export type ClosurePage = Readonly<{ root: string; records: readonly WireBlock[] }>

export type BootInput = Readonly<{ head: string; input?: string }>
export type SendInput = Readonly<{ head: string; text: string }>
export type CloseInput = Readonly<{ head: string }>

export type WireFault = Readonly<{ fault: Readonly<{ code: string; hint?: string }> }>

/** Notices carry no payload data — a tape notice says "this head's tape
 * moved, re-read your doors"; the beat proves the wire lives. */
export type Notice =
  | Readonly<{ kind: "tape"; head: string; tip: string }>
  | Readonly<{ kind: "fault"; code: string; hint?: string }>
  | Readonly<{ kind: "beat" }>

export const BEAT_MS = 25000
/** Silence past this = a torn wire: tear down and reconnect. */
export const SILENCE_MS = 90000
