import type { BlockId } from "./codec.ts"
import type { HeadName } from "./names.ts"

/**
 * HeadState is the persisted value (§6.1); the Head aggregate validates
 * transitions; RecordStore stays the durable truth. `inputQueue` is a
 * durable FIFO of BlockIds (§6.5).
 */
export type HeadStatus = "open" | "closed"

export type HeadState = Readonly<{
  name: HeadName
  tip: BlockId
  epoch: number
  status: HeadStatus
  inputQueue: readonly BlockId[]
}>

/** Epoch is a non-negative safe integer; a transition faults before
 * overflow (§6.2). */
export const isLawfulEpoch = (epoch: number): boolean =>
  Number.isSafeInteger(epoch) && epoch >= 0
