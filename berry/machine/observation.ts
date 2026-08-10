import type { Fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import type { ModelEvent } from "../ports/model.ts"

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
  reasoningVolume: number
  /** §10.10: the bytes of a call being written — a model writing a file
   * emits no text, and the count is the one sign of life. */
  callBytes: number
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

const IDLE: Activity = { busy: false, phase: "idle", text: "", reasoningVolume: 0, callBytes: 0, fault: null, retryDelayMs: null }

/** §10.10: volume and call bytes report on a heartbeat, never per token. */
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

  /** Progress (§10.10): words as they stream; call bytes and reasoning
   * volume on a heartbeat. Reasoning stays transient, never a block. */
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
      const next: Activity = { ...current, busy: true, phase: "reasoning", reasoningVolume: event.volume }
      this.activity.set(head, next)
      this.beat(head, next, current.phase !== "reasoning")
      return
    }
    if (event.kind === "call") {
      const next: Activity = { ...current, busy: true, phase: "generating", callBytes: current.callBytes + event.inputDelta.length }
      this.activity.set(head, next)
      this.beat(head, next, current.phase !== "generating")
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
   * the surface — a climbing head states the fault it climbs from and
   * the delay before the next attempt. */
  retrying(head: HeadName, fault: Fault, retryDelayMs: number): void {
    const current = this.activity.get(head) ?? IDLE
    this.write(head, { ...current, busy: true, phase: "retrying", fault, retryDelayMs })
  }

  /** Only the committed tip identity — reconnecting surfaces derive
   * state from RecordStore (§10.6). Settlement clears the register. */
  settled(head: HeadName, tip: BlockId): void {
    this.activity.delete(head)
    this.beats.delete(head)
    this.emit({ kind: "settled", head, tip })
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
