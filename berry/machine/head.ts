import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import { HEAD_CLOSED, isLawfulEpoch } from "../core/head.ts"
import type { HeadChange } from "../core/store-model.ts"

/**
 * Head — transition validation over one captured HeadState (§6.1, §20).
 * The aggregate composes lawful HeadChanges; the store applies them
 * mechanically under the persisted CAS fence, which stays the one
 * correctness fence across competing instances, recovery and late
 * completion (§6.4). Every transition asserts the captured tip and epoch,
 * so a stale composer applies nothing (§6.3).
 */
export class Head {
  private readonly captured: HeadState

  constructor(captured: HeadState) {
    this.captured = captured
    Object.freeze(this)
  }

  /** Branch or boot: a new Head at an existing block (§6.6). Creation alone
   * schedules nothing (§13.3); a supplied input is its first queue entry. */
  static create(name: HeadName, tip: BlockId, enqueued: readonly BlockId[] = []): HeadChange {
    return { name, expect: null, tip, epoch: 0, status: "open", dequeued: 0, enqueued: [...enqueued] }
  }

  /**
   * Settlement advance (§6.3): compare-and-set on the captured tip and
   * epoch, dequeuing only the captured input prefix — later arrivals stay
   * queued. Every transition increments the epoch (§6.2 faults before
   * overflow). Close (§6.7) is this same transition with `close` set —
   * there is no second close mechanism; queued inputs stay readable,
   * never processed, and the name never returns (§6.6).
   */
  advance(tip: BlockId, dequeued: number, enqueued: readonly BlockId[] = [], close = false): HeadChange {
    this.mustBeOpen()
    if (dequeued < 0 || dequeued > this.captured.inputQueue.length) {
      throw fault("head_dequeue_invalid", { head: this.captured.name, dequeued })
    }
    return {
      name: this.captured.name,
      expect: this.fence(),
      tip,
      epoch: this.nextEpoch(),
      status: close ? "closed" : "open", // §6.7: a self-sys_close commits its own success there
      dequeued,
      enqueued: [...enqueued],
    }
  }

  /** Enqueue (§6.5): arrival changes neither the captured tip nor the
   * epoch. A closed target faults — input is never silently dropped
   * (§7.1). */
  enqueue(blocks: readonly BlockId[]): HeadChange {
    this.mustBeOpen()
    return {
      name: this.captured.name,
      expect: this.fence(),
      tip: this.captured.tip,
      epoch: this.captured.epoch,
      status: "open",
      dequeued: 0,
      enqueued: [...blocks],
    }
  }

  /** Interrupt fence (§7.7): the epoch increments so the active Step's
   * settlement loses its CAS. A bare interrupt is the user's cancel and
   * cancels the WHOLE debt — the queue flushes in this same fence
   * commit, so no cancelled input fires later at the next ingress or at
   * boot; the flushed blocks stay readable in the store. A caused
   * interrupt is a drive gesture: the queue stands and the cause
   * enqueues atomically — the interrupter wants the pass that reads it. */
  interrupt(cause?: BlockId): HeadChange {
    this.mustBeOpen()
    return {
      name: this.captured.name,
      expect: this.fence(),
      tip: this.captured.tip,
      epoch: this.nextEpoch(),
      status: "open",
      dequeued: cause === undefined ? this.captured.inputQueue.length : 0,
      enqueued: cause === undefined ? [] : [cause],
    }
  }

  private mustBeOpen(): void {
    if (this.captured.status !== "open") {
      throw fault(HEAD_CLOSED, { head: this.captured.name })
    }
  }

  private fence(): Readonly<{ tip: BlockId; epoch: number }> {
    return { tip: this.captured.tip, epoch: this.captured.epoch }
  }

  private nextEpoch(): number {
    const next = this.captured.epoch + 1
    if (!isLawfulEpoch(next)) {
      throw fault("head_epoch_overflow", { head: this.captured.name, epoch: this.captured.epoch }) // §6.2
    }
    return next
  }
}
