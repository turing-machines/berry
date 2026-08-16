import type { Fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import type { ModelEvent, ModelUsage } from "../ports/model.ts"

/**
 * Observation is one channel and never a commit path (§10.6): transient
 * events for streaming, a settlement notification carrying only the
 * committed tip identity, runtime state and structured runtime faults.
 * The per-Head activity register (§10.7) is the one truth: every notice
 * derives from a register write — `state` restates the register sans
 * text, text rides `delta` — so a poller and a subscriber can never
 * hold different machines. A live head reasoned for minutes behind a
 * glass showing a frozen zero, and its user read deep work as death:
 * the sign of life must arrive where the user looks, not only where
 * the register sits.
 */
export type Phase = "generating" | "reasoning" | "tool" | "retrying" | "idle"

/** The register entry sans the streaming text — what a `state` notice
 * restates whole. Replacement is the reader's only gesture; a field
 * that cannot be merged cannot go stale. */
export type ActivityState = Readonly<{
  busy: boolean
  phase: Phase
  /** §10.10: progress speaks tokens, the model's own unit — the
   * pass-cumulative stream-side estimate the events carry. */
  reasoningTokens: number
  /** §10.10: the tokens of a call being written — a model writing a file
   * emits no text, and the count is the one sign of life. */
  callTokens: number
  /** §10.10: the provider's stated usage for the pass just ended —
   * prompt tokens in, completion tokens out, the reasoning share when
   * detailed. Lands with the terminal event, survives the tool phase,
   * clears with settlement or the next pass. */
  usage: ModelUsage | null
  /** §10.13: the runtime fault still governing this head — the wire
   * fault a retrying pass climbs from, or `model_stalled` on a rested
   * head until ingress re-arms it. Runtime truth, never a record. */
  fault: Fault | null
  /** While retrying: the delay before the next attempt. */
  retryDelayMs: number | null
}>

export type Activity = ActivityState & Readonly<{ text: string }>

export type Notice =
  | Readonly<{ kind: "state"; head: HeadName; state: ActivityState }>
  | Readonly<{ kind: "delta"; head: HeadName; text: string }>
  | Readonly<{ kind: "settled"; head: HeadName; tip: BlockId }>
  | Readonly<{ kind: "fault"; head: HeadName; fault: Fault }>
  /** §11.17: the live-process register moved — a view published,
   * withdrawn or died with its process. Invalidation, not duplication:
   * no payload rides; subscribers re-read the /processes door. */
  | Readonly<{ kind: "processes"; head: HeadName }>
  /** §5.6: the record grew OUTSIDE any head's pass (an imported
   * closure landed) — cursors re-read /graph. */
  | Readonly<{ kind: "graph" }>
  /** §7.7/§10.6: the head's served record/queue truth moved OUTSIDE a
   * settlement — an ingress enqueue, a landed teaching, an interrupt's
   * flush. Invalidation, not duplication: no payload rides;
   * subscribers re-read /record. The interrupt was the SECOND silent
   * write (the closure landing was the first): a live glass watched a
   * flushed queue age past ten minutes over an idle machine, because
   * no notice ever told it to look again — the user read the stale
   * count as a blocked system. */
  | Readonly<{ kind: "queue"; head: HeadName }>
  /** §10.6 liveness: the door's beat — the ONE unconditional notice,
   * carrying nothing; a subscriber hearing silence past a few beats
   * tears and reconnects. NEVER a wake: waking on beats is polling
   * reborn. */
  | Readonly<{ kind: "beat" }>

const IDLE: Activity = { busy: false, phase: "idle", text: "", reasoningTokens: 0, callTokens: 0, usage: null, fault: null, retryDelayMs: null }

/** §10.10: token counts report on a heartbeat, never per delta. */
const HEARTBEAT_MS = 1000

export class Observation {
  private readonly activity = new Map<HeadName, Activity>()
  private readonly beats = new Map<HeadName, number>()
  private readonly listeners = new Set<(notice: Notice) => void>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  subscribe(listener: (notice: Notice) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  activityOf(head: HeadName): Activity {
    return this.activity.get(head) ?? IDLE
  }

  begin(head: HeadName): void {
    this.write(head, { ...IDLE, busy: true, phase: "generating" })
  }

  /** Progress (§10.10): words as they stream; token counts on a
   * heartbeat — the register mirrors the events' own arithmetic, it
   * never counts. Reasoning stays transient, never a block. */
  event(head: HeadName, event: ModelEvent): void {
    const current = this.activity.get(head) ?? IDLE
    if (event.kind === "text") {
      const next: Activity = { ...current, busy: true, phase: "generating", text: current.text + event.delta }
      this.activity.set(head, next)
      if (current.phase !== "generating") this.emitState(head, next)
      this.emit({ kind: "delta", head, text: event.delta })
      return
    }
    if (event.kind === "reasoning") {
      const next: Activity = { ...current, busy: true, phase: "reasoning", reasoningTokens: event.tokens }
      this.activity.set(head, next)
      this.beat(head, next, current.phase !== "reasoning")
      return
    }
    if (event.kind === "call") {
      const next: Activity = { ...current, busy: true, phase: "generating", callTokens: event.tokens }
      this.activity.set(head, next)
      this.beat(head, next, current.phase !== "generating")
      return
    }
    if (event.kind === "retry") {
      // The carrier's retry, mirrored verbatim (§10.13 stated on the
      // channel): the carrier owns it, the register only reflects the
      // foreign fact — exactly as it reflects the provider's usage.
      this.retrying(head, event.fault, event.delayMs)
      return
    }
    if (event.kind === "end" && event.usage !== null) {
      // §10.10: the provider's word lands as a structural write — it
      // states itself at once and stays readable through the tool phase.
      this.write(head, { ...current, usage: event.usage })
      return
    }
  }

  phase(head: HeadName, phase: Phase): void {
    const current = this.activity.get(head) ?? IDLE
    if (current.phase === phase) return
    this.write(head, { ...current, busy: phase !== "idle", phase })
  }

  /** §16.4: scheduler failures emit structured runtime faults before the
   * idle notification — never swallowed as apparent work. The register
   * keeps the fault, so a poller reads the same truth (§10.7). */
  fault(head: HeadName, fault: Fault): void {
    const current = this.activity.get(head) ?? IDLE
    const next: Activity = { ...current, fault }
    this.activity.set(head, next)
    this.emit({ kind: "fault", head, fault })
    this.emitState(head, next)
  }

  /** §10.13: the silent rung is silent toward the record, never toward
   * the observer — a climbing head states the fault it climbs from and
   * the delay before the next attempt. */
  retrying(head: HeadName, fault: Fault, retryDelayMs: number): void {
    const current = this.activity.get(head) ?? IDLE
    this.write(head, { ...current, busy: true, phase: "retrying", fault, retryDelayMs })
  }

  /** Only the committed tip identity — reconnecting clients derive
   * state from RecordStore (§10.6). Settlement clears the register. */
  settled(head: HeadName, tip: BlockId): void {
    this.activity.delete(head)
    this.beats.delete(head)
    this.emit({ kind: "settled", head, tip })
  }

  /** §7.7/§10.6 totality: every commit that moves a head's
   * record/queue truth outside a settlement fires this — the enqueue,
   * the landed teaching, the interrupt's flush. A silent write
   * strands every mirror. */
  queueChanged(head: HeadName): void {
    this.emit({ kind: "queue", head })
  }

  /** The loop went quiet. A governing fault survives (§10.13: a rested
   * head keeps its stall readable until ingress re-arms it); otherwise
   * the register clears. */
  idle(head: HeadName): void {
    const fault = this.activity.get(head)?.fault ?? null
    if (fault === null) {
      this.activity.delete(head)
      this.beats.delete(head)
      this.emitState(head, IDLE)
      return
    }
    this.write(head, { ...IDLE, fault })
  }

  /** Every structural write states itself; heartbeat ticks throttle. */
  private write(head: HeadName, next: Activity): void {
    this.activity.set(head, next)
    this.beats.delete(head)
    this.emitState(head, next)
  }

  private beat(head: HeadName, next: Activity, flip: boolean): void {
    const last = this.beats.get(head)
    const now = this.now()
    if (!flip && last !== undefined && now - last < HEARTBEAT_MS) return
    this.beats.set(head, now)
    this.emitState(head, next)
  }

  private emitState(head: HeadName, activity: Activity): void {
    const { text: _text, ...state } = activity
    this.emit({ kind: "state", head, state })
  }

  /** §11.17: the live-process register moved for this head — one
   * invalidation notice, no payload; subscribers re-read /processes. */
  processesChanged(head: HeadName): void {
    this.emit({ kind: "processes", head })
  }

  /** §5.6: blocks landed OUTSIDE any head's pass (closure ingress) —
   * the one formerly-silent write; with this notice the event model is
   * total and no cursor needs a safety poll. */
  graphChanged(): void {
    this.emit({ kind: "graph" })
  }

  private emit(notice: Notice): void {
    for (const listener of this.listeners) {
      try {
        listener(notice)
      } catch {
        // a broken listener loses a line, never the work
      }
    }
  }
}
