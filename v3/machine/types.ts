import type { JsonValue } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import type { Fault } from "../core/fault.ts"
import type { Provenance } from "../core/block.ts"
import type { LlmConfig } from "../ports/llm.ts"
import type { ProcessBridge, StreamFraming } from "../ports/process-bridge.ts"

/**
 * Composition supplies external adapters, secrets, authority and fixed
 * operational limits; none is portable graph state (§10). The capability set
 * is immutable for one Machine lifetime.
 */
export type Capabilities = Readonly<{
  computer: boolean
}>

export type MachineConfig = Readonly<{
  /** Default model when no `llm/config` binding projects one. */
  llm: LlmConfig
  maxWindowBlocks?: number
  /** Fixed operational limit on Steps inside one LLM-backed tool call. */
  toolStepLimit: number
  /** How many distinct calls one pass may land (§13). A degenerate
   * completion repeats a call without end; the record is bounded and the
   * overflow is stated, never silently dropped. */
  maxCallsPerPass?: number
  /** The first retry delay after a failed attempt over queued input (§4);
   * it doubles while failures continue and resets on the first settled
   * Step. */
  retryBaseMs?: number
  /** Wall budget for one Computer-backed user tool call (§7). A call
   * outliving it DETACHES: the session switches to the persistent delivery
   * path, the call settles stating the leash, and the process lives on as a
   * daemon until its exit or sys_stop. Absent means unbudgeted. */
  toolProcessBudgetMs?: number
  /** Grace period before a stop escalates through the Computer adapter. */
  stopGraceMs: number
  /** Credential scrubber supplied by composition (§10): every TEXT the
   * machine writes onto the record passes through it; byte frames land
   * exact and scrub at egress projections instead. */
  redact?: (text: string) => string
  /** Optional transport framing for launched sessions (§7). The launch
   * declares its framing; composition supplies the bridge for it. */
  bridgeFactory?: (framing: StreamFraming) => ProcessBridge
}>

/** The runtime activity register, as a read view: what the Machine is doing
 * for one Head RIGHT NOW. Surfaces mirror this instead of reconstructing it
 * from event history, so a reconnecting surface reads the same truth a
 * subscribed one accumulated. Never durable: a restart resets it, recovery
 * re-schedules, and live Steps fill it again. */
export type HeadActivity = Readonly<{
  /** A Step is in flight or scheduled for this Head. */
  busy: boolean
  /** The running Step's reported phase, once it reported one. */
  phase?: "generating" | "thinking" | "tool"
  /** The call being dispatched when phase is "tool". */
  tool?: string
  /** Accumulated text of the pass streaming right now. The durable unit
   * stays the settled block (§12) — this is the same transient the deltas
   * carry, held so a reconnecting surface re-seeds its preview instead of
   * losing it. Cleared the moment the pass settles or dies. */
  streamed?: string
  /** How much REASONING has arrived in this pass, in characters. Reasoning
   * is never durable and never shown as words — but its volume is the one
   * fact that tells a thinking pass from a hung one, and a surface with a
   * spinner and no number cannot tell them apart. */
  thought?: number
  /** How much this pass has PRODUCED, in characters: its words plus the
   * bytes of any call it is writing. The words also arrive as deltas; the
   * call's bytes arrive nowhere else. */
  produced?: number
}>

/** Transient observation channel (§7): reports Machine activity but never
 * becomes durable state. RecordStore remains the source of truth. */
export type MachineEvent =
  | Readonly<{
      /** `tool` names the call being dispatched when status is "tool", so a
       * surface can show real per-call progress. */
      kind: "status"
      head: HeadName
      status: "generating" | "thinking" | "tool" | "idle"
      tool?: string
      /** Characters of reasoning so far, while the pass is thinking: a
       * number that keeps moving is aliveness, and one that stops is not.
       * Reported on a heartbeat, never per token. */
      thought?: number
      /** Characters this pass has PRODUCED — words, and the bytes of a
       * call it is writing. A model writing a file into a call sends no
       * text at all, and a silent channel reads as a dead one. */
      produced?: number
    }>
  | Readonly<{ kind: "text"; head: HeadName; delta: string }>
  | Readonly<{ kind: "committed"; head: HeadName; tip: BlockId }>
  | Readonly<{ kind: "fault"; head?: HeadName; fault: Fault }>

export type MachineObserver = (event: MachineEvent) => void

/** Provenance constructors: assigned at the Machine admission boundary (§3). */
export const machineProvenance = (op: string, data?: JsonValue): Provenance => ({
  kind: "machine",
  data: data === undefined ? { op } : { op, data },
})

export const llmProvenance = (config: LlmConfig): Provenance => ({
  kind: "llm",
  data: { provider: config.model.provider, model: config.model.model },
})

export const processProvenance = (process: string): Provenance => ({
  kind: "process",
  data: { process },
})

export const adapterProvenance = (adapter: string): Provenance => ({
  kind: "adapter",
  data: { adapter },
})
