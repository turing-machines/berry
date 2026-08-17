import { fault, isFault } from "../core/fault.ts"
import type { Block } from "../core/block.ts"
import type { HeadName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import { HEAD_UNKNOWN } from "../core/head.ts"
import type { HeadChange } from "../core/store-model.ts"
import { HEAD_FENCE_LOST } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { sleepUnlessAborted } from "./sleep.ts"

/** Congestion backoff between fence retries — small and doubling, capped
 * so a storm resolves in tens of milliseconds, never a hot loop. */
const RETRY_BASE_MS = 1
const RETRY_MAX_MS = 50

/** §6.9's congestion pace as ONE statement, shared by every
 * out-of-Step CAS loop: the delay after the n-th lost fence (doubling
 * from 1ms, capped). The doors' own recompose loops — which mint fresh
 * blocks per attempt and so cannot ride commitWithFenceRetry — pace
 * themselves with this instead of spinning hot. */
export const fenceDelayMs = (lost: number): number => Math.min(RETRY_BASE_MS * 2 ** lost, RETRY_MAX_MS)

/** §6.9: the one bound on foreign-fence catch-up — how many times a
 * settlement whose FOREIGN target moved re-reads and recomposes before
 * conceding. One decision, one home; dispatch and recovery consume it.
 * (The own-fence enqueue retry below is congestion, not staleness, and
 * stays unbounded.) */
export const FOREIGN_FENCE_RETRY_LIMIT = 8

/**
 * The one fence-retry for out-of-Step head mutations (send ingress,
 * process delivery, teaching input): re-read, recompose, recommit. The
 * persisted CAS stays the correctness fence (§6.4); this loop is only how
 * a late composer catches up. Every caller's change is a pure enqueue or
 * an intent valid against any fresh state (the interrupt), recomposed
 * from a fresh read, so a lost fence here is congestion, never
 * staleness — the retry is unbounded with a small backoff (a fixed bound
 * of eight once marked a live daemon `lost` under load, §11.4), cut only
 * by the caller's lifetime signal.
 */
export const commitWithFenceRetry = async (
  records: RecordStore,
  head: HeadName,
  change: (state: HeadState) => HeadChange,
  blocks: readonly Block[] = [],
  signal?: AbortSignal,
): Promise<void> => {
  for (let delayMs = RETRY_BASE_MS; ; delayMs = Math.min(delayMs * 2, RETRY_MAX_MS)) {
    const state = (await records.snapshot()).head(head)
    if (state === undefined) throw fault(HEAD_UNKNOWN, { head })
    try {
      await records.commit({ blocks, headChanges: [change(state)] })
      return
    } catch (error) {
      if (!isFault(error) || error.fault.code !== HEAD_FENCE_LOST) throw error
      if (signal?.aborted === true) throw error // shutdown cuts the retry; the loss stands
      await sleepUnlessAborted(delayMs, signal)
    }
  }
}
