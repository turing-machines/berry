import { fault, isFault } from "../core/fault.ts"
import type { Block } from "../core/block.ts"
import type { HeadName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { HeadChange } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"

/**
 * The one fence-retry for out-of-Step head mutations (send ingress,
 * process delivery, teaching input): re-read, recompose, recommit. The
 * persisted CAS stays the correctness fence (§6.4); this loop is only
 * how a late composer catches up.
 */
export const commitWithFenceRetry = async (
  records: RecordStore,
  head: HeadName,
  change: (state: HeadState) => HeadChange,
  blocks: readonly Block[] = [],
): Promise<void> => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const state = await records.getHead(await records.snapshot(), head)
    if (state === undefined) throw fault("head_unknown", { head })
    try {
      await records.commit({ blocks, applyRefs: [], headChanges: [change(state)] })
      return
    } catch (error) {
      if (isFault(error) && error.fault.code === "head_fence_lost" && attempt < 7) continue
      throw error
    }
  }
}
