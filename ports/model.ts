import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import type { BlockId, Bytes } from "../core/codec.ts"
import type { ContentMessage, MessagePart, ToolCall, ToolResult } from "../core/message.ts"

/**
 * The Model port (§10). The port streams because text, audio, tool
 * fragments and media share no one response shape (§10.1), and `ModelEvent`
 * is the whole alphabet: text deltas, a content-neutral progress heartbeat,
 * cumulative reasoning and call-input token counts, call fragments correlated
 * by index, complete media units, and one terminal `end` bearing the continuation carry and the
 * provider-stated usage. Faults are thrown, never events. Adapters
 * translate only between this shape and wire formats; quirks stop there
 * (§17.1), and the wire-to-record path transforms only in the adapter's
 * own declared absorber set (§10.17).
 */
export type ModelRef = Readonly<{ provider: string; model: string }>

export type ModelConfig = Readonly<{ model: ModelRef; params?: JsonValue }>

/**
 * §10.10: the provider's own accounting of a pass — prompt tokens in,
 * completion tokens out, the reasoning share when the provider details
 * it. The one exact token truth this wire speaks; it arrives with the
 * stream's final chunk, so every live count is the adapter's estimate
 * and only `usage` is the provider's word.
 */
export type ModelUsage = Readonly<{ input: number; output: number; reasoning: number | null }>

/** §10.5: the wire dialect's refusal of media it has no shape for —
 * minted by adapters before any request, matched by Machine's ladder as
 * a deterministic compose-class teaching (§10.13). The shared floor both
 * may import. */
export const MODEL_MEDIA_UNSUPPORTED = "model_media_unsupported"

/** §10.13: the provider refused the request itself — a deterministic
 * 4xx, never the wire: an unchanged retry ends identically forever, so
 * the ladder teaches from the first strike instead of spinning (a live
 * machine spun model_transport on a 400 while the glass said "working").
 * Minted by the adapters' one classifier; matched by Machine's ladder. */
export const MODEL_REJECTED = "model_rejected"
/** The carrier's terminal fault: a stream failed AFTER its first
 * event — a started stream is never restarted or spliced by the
 * carrier (one pass, one generation), so the machine re-runs the
 * whole pass, exactly as it re-runs a lost fence. Transport failures
 * before the first event never surface at all: the carrier retries
 * them below the port. */
export const NO_CARRIER = "no_carrier"

/** `tokens` on `reasoning` and `call` is the pass-cumulative stream-side
 * estimate, minted by the one estimator in the wire dialect — the chat
 * wire streams no live counts (§10.10). Decode ignores it; the register
 * mirrors it. */
export type ModelEvent =
  | Readonly<{ kind: "text"; delta: string }>
  | Readonly<{ kind: "progress" }>
  | Readonly<{ kind: "reasoning"; tokens: number }>
  | Readonly<{ kind: "call"; index: number; tool: string; inputDelta: string; tokens: number }>
  | Readonly<{ kind: "media"; mediaType: string; bytes: Bytes }>
  /** The carrier's in-stream retry statement (adapters never mint
   * it): attempt count, the sleep before the next try, and the fault
   * it retries from. Decode ignores it; the register mirrors it as
   * the retrying phase. */
  | Readonly<{ kind: "retry"; attempt: number; delayMs: number; fault: Fault }>
  | Readonly<{ kind: "end"; carry: JsonValue | null; usage: ModelUsage | null }>

/**
 * §10.3/§10.5: one materialized media unit — transient, never stored,
 * pure JSON (base64 `data`) so the composed context still passes the
 * redactor's one canonical text form (§11.16). It rides BESIDE the
 * compact reference, never replacing it: the model keeps the address to
 * name and re-read, and gains the bytes.
 */
export type MediaPart = Readonly<{ kind: "media"; mediaType: string; data: string; name?: string }>

export type ProjectedPart = MessagePart | MediaPart

/**
 * One Window message with its BlockId — Berry ids supply wire
 * correlation; provider-minted ids stay transient adapter state (§10.16).
 * Projection rides beside the decoded message, derived at context build
 * (§10.2/§15.9), so the adapter renders without reading a store: content
 * parts arrive with references projected — the prepared input's accepted
 * media materialized among them (§10.3) — a `tool_result` arrives as the
 * enriched provider-facing value with the continued read's media beside
 * it, and a `tool_call` renders from `tool` and `input` alone (§14.6) —
 * the shapes make a missing projection unrepresentable.
 */
export type WindowMessage =
  | Readonly<{ id: BlockId; message: ContentMessage; projected: readonly ProjectedPart[] }>
  | Readonly<{ id: BlockId; message: ToolCall }>
  | Readonly<{ id: BlockId; message: ToolResult; rendered: JsonValue; media?: readonly MediaPart[] }>

/** A rendered tool declaration: exact schemas come only from the filtered
 * table (§17.8); rendering adds wording, never semantics (§17.3). */
export type ToolDeclaration = Readonly<{ name: string; description: string; input: JsonValue }>

/**
 * The composed context in the one §10.9 order: system region (identity,
 * the declared system region, the §10.9 regions — STORE, PROCESSES, RUNS, ANNOUNCEMENTS, NOTICES), Window oldest to newest ending with the
 * prepared deliveries, the turn brief as the transient tail. Tools ride
 * beside the messages; no adapter reorders any of it.
 */
export type ModelContext = Readonly<{
  system: readonly MessagePart[]
  window: readonly WindowMessage[]
  brief: string
  tools: readonly ToolDeclaration[]
  carry: JsonValue | null
}>

/**
 * §10.21 THE LIVE WIRE — a streaming model is a MODEL and its turn is
 * a PASS: one stepping mechanism for every model, whatever its
 * modalities. `live` opens the STANDING vendor session (transport
 * state, adapter-held, machine-cached by head) and returns its wire;
 * the wire's `turn` is the pass verb — it delivers the composed
 * context's fresh tail into the session and yields the provoked (or
 * already-buffered) model turn as ORDINARY ModelEvents, so the Step
 * folds, settles and dispatches it exactly like any chat pass. Beside
 * the turn plane runs the BYTE plane: input bytes in, item-tagged
 * output chunks and settled INPUT transcripts out — bytes die at the
 * port plane, transcripts are the keyboard (they land as ingress).
 * Laws, each bought on a live tape (docs/LIVE.md):
 *  - transcripts settle, never increment; each stream has ONE text
 *    witness — a text part on a byte wire is a leak;
 *  - the vendor wire is mortal, the wire object is not: resumption
 *    and rotation are the dialect's own, invisible above;
 *  - cut is honest but local;
 *  - the byte iterable ends exactly once.
 */
export type LiveRate = Readonly<{ input: number; output: number }>

/** The byte plane's alphabet — everything the record cannot hold. */
export type LiveByteEvent =
  | Readonly<{ kind: "chunk"; item: string; bytes: Bytes }>
  /** A settled INPUT transcript — the keyboard: the caller lands it
   * as ordinary head ingress; the next pass reads it. */
  | Readonly<{ kind: "transcript"; text: string }>
  | Readonly<{ kind: "cut"; item: string }>
  | Readonly<{ kind: "fault"; message: string }>
  | Readonly<{ kind: "end"; cause: string; message?: string }>

export type LiveWire = Readonly<{
  /** The stream physics — the sample rate each direction carries. */
  rate: LiveRate
  /** Input-stream bytes, verbatim into the session. */
  input(bytes: Bytes): void
  /** The byte plane out: chunks, input transcripts, cuts, one end. */
  events: AsyncIterable<LiveByteEvent>
  /** THE PASS VERB: deliver the context's fresh tail (trailing
   * deliveries; pending tool results in emission order) and yield the
   * model's turn as ordinary ModelEvents — text deltas are the output
   * transcript, `call` events are its tool calls, one terminal `end`.
   * Buffered vendor turns (spoken while no pass ran) flush first. */
  turn(context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent>
  /** Orderly stop: closes the vendor session; the byte plane's `end`
   * still lands exactly once. */
  close(): void
}>

/**
 * §10.22 THE CARD — the selected model's own facts as ONE record,
 * following the ModelRef by construction (the zoo-knowledge law): the
 * adapter answers from its catalog or its family table, so switching
 * `model/config` switches every fact with it, and no second registry
 * can restate one. The card is FACTS, never instructions: it says
 * WHETHER (a modality, a window, a dial, a floor); HOW to spell any
 * of it on a wire stays absorbed in the adapter (§10.17). Every field
 * is optional and every absence has a named degrade — an absent card
 * degrades whole: text-only, no window declaration, not live, the
 * universal walls. The shape is modality-agnostic: a model is
 * described by what it reads and emits (media-type patterns), never
 * by a type name — a future model of any nature is a card with other
 * patterns, not a new interface.
 */
export type ModelCard = Readonly<{
  /** Input modalities as media-type patterns, narrowed to what the
   * adapter's wire carries end-to-end (§10.5). Absent: text-only —
   * Machine materializes nothing and descriptors stay compact. */
  modalities?: readonly string[]
  /** Output modalities the model emits beyond text. Absent: text. */
  outputModalities?: readonly string[]
  /** §9.5: total context length in the model's own unit (tokens).
   * Absent: no declaration — the composition ceiling stands alone. */
  contextWindow?: number
  /** The model's stated generation cap in tokens. Absent: unknown. */
  outputLimit?: number
  /** §10.21: the model steps through the live wire — its turn rides a
   * standing session, not a request. Absent: not live. */
  live?: boolean
  /** The model reasons before speaking. `dial` names the knob's shape
   * when one exists (facts, not spellings); `mandatory` marks models
   * whose reasoning cannot be disabled; `stallFloorMs` states how long
   * the model lawfully pauses mid-stream while thinking — the carrier
   * raises its mid-stream wall to at least this floor, staying
   * vendor-blind (it reads a number that follows the ref, no name). */
  reasoning?: Readonly<{
    dial?: Readonly<{ kind: "effort"; levels: readonly string[] } | { kind: "budget"; min: number; max: number } | { kind: "toggle" }>
    mandatory?: boolean
    stallFloorMs?: number
  }>
  /** Temperature in one slot, three regimes: absent/true — the caller's
   * value rides; false — the model rejects the param; a number — the
   * model mandates that pinned value. */
  temperature?: boolean | number
  /** The model can emit several tool calls in one pass. Absent: unknown. */
  parallelCalls?: boolean
  /** A short human name for pickers; absent, the ref's own id shows. */
  label?: string
}>

/** One catalog row: a selectable model and its card, as `list` serves
 * them — the union over adapters IS the machine's model catalog. */
export type ModelEntry = Readonly<{ ref: ModelRef; card?: ModelCard }>

export interface Model {
  generate(config: ModelConfig, context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent>
  /** §10.21: open the standing session on the selected realtime model
   * and return its wire. Absent method or a non-live model refuses
   * teachably — the caller learns the lawful selection, never a hang. */
  live?(config: ModelConfig, context: ModelContext, signal: AbortSignal): Promise<LiveWire>
  /** §10.22: the selected model's card — the ONE per-model question;
   * every fact above derives from it. Absent method or unknown model
   * means undefined — the whole-card degrade. Never throws: an
   * unreachable catalog degrades and re-asks, it does not fault a pass. */
  card?(ref: ModelRef): Promise<ModelCard | undefined>
  /** §10.22: the adapter's curated catalog — the models it stands
   * behind for selection, cards riding where known. Absent method
   * means the adapter offers no catalog (its models are still lawful
   * refs — the catalog curates, it never fences; §10.18's provider
   * fence is the only gate). */
  list?(): Promise<readonly ModelEntry[]>
}
