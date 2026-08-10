import type { Fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import type { ModelEvent } from "../ports/model.ts"

/**
 * Observation is one channel and never a commit path (§10.6): transient
 * events for streaming, a settlement notification carrying only the
 * committed tip identity, runtime status and structured runtime faults.
 * Machine mirrors the channel in a per-Head activity register (§10.7) —
 * busy, phase, and the accumulated text of the running pass — so a
 * surface that just connected reads the same truth a subscribed one
 * accumulated. Settlement clears it; restart resets it; it never
 * replaces tip, queue or status.
 */
export type Phase = "generating" | "reasoning" | "tool" | "idle"

export type Activity = Readonly<{
  busy: boolean
  phase: Phase
  text: string
  reasoningVolume: number
  /** §10.10: the bytes of a call being written — a model writing a file
   * emits no text, and the count is the one sign of life. */
  callBytes: number
}>

export type Notice =
  | Readonly<{ kind: "status"; head: HeadName; phase: Phase }>
  | Readonly<{ kind: "delta"; head: HeadName; text: string }>
  | Readonly<{ kind: "call"; head: HeadName; bytes: number }>
  | Readonly<{ kind: "settled"; head: HeadName; tip: BlockId }>
  | Readonly<{ kind: "fault"; head: HeadName; fault: Fault }>

const IDLE: Activity = { busy: false, phase: "idle", text: "", reasoningVolume: 0, callBytes: 0 }

export class Observation {
  private readonly activity = new Map<HeadName, Activity>()
  private readonly listeners = new Set<(notice: Notice) => void>()

  subscribe(listener: (notice: Notice) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  activityOf(head: HeadName): Activity {
    return this.activity.get(head) ?? IDLE
  }

  begin(head: HeadName): void {
    this.activity.set(head, { busy: true, phase: "generating", text: "", reasoningVolume: 0, callBytes: 0 })
    this.emit({ kind: "status", head, phase: "generating" })
  }

  /** Progress (§10.10): words while producing, volume on a heartbeat
   * while reasoning — reasoning stays transient, never a block. */
  event(head: HeadName, event: ModelEvent): void {
    const current = this.activity.get(head) ?? IDLE
    if (event.kind === "text") {
      this.activity.set(head, { ...current, busy: true, phase: "generating", text: current.text + event.delta })
      if (current.phase !== "generating") this.emit({ kind: "status", head, phase: "generating" })
      this.emit({ kind: "delta", head, text: event.delta })
      return
    }
    if (event.kind === "reasoning") {
      this.activity.set(head, { ...current, busy: true, phase: "reasoning", reasoningVolume: event.volume })
      if (current.phase !== "reasoning") this.emit({ kind: "status", head, phase: "reasoning" })
      return
    }
    if (event.kind === "call") {
      // §10.10: a pass writing only calls emits no text — the growing
      // byte count is its sign of life.
      const bytes = current.callBytes + event.inputDelta.length
      this.activity.set(head, { ...current, busy: true, phase: "generating", callBytes: bytes })
      if (current.phase !== "generating") this.emit({ kind: "status", head, phase: "generating" })
      this.emit({ kind: "call", head, bytes })
      return
    }
  }

  phase(head: HeadName, phase: Phase): void {
    const current = this.activity.get(head) ?? IDLE
    if (current.phase === phase) return
    this.activity.set(head, { ...current, busy: phase !== "idle", phase })
    this.emit({ kind: "status", head, phase })
  }

  /** Only the committed tip identity — reconnecting surfaces derive
   * state from RecordStore (§10.6). Settlement clears the register. */
  settled(head: HeadName, tip: BlockId): void {
    this.activity.delete(head)
    this.emit({ kind: "settled", head, tip })
  }

  /** §16.4: scheduler failures emit structured runtime faults before the
   * idle notification — never swallowed as apparent work. */
  fault(head: HeadName, fault: Fault): void {
    this.emit({ kind: "fault", head, fault })
  }

  idle(head: HeadName): void {
    this.activity.delete(head)
    this.emit({ kind: "status", head, phase: "idle" })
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
