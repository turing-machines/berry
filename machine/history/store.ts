import type { Address } from "./address.ts"
import type { Block } from "./block.ts"

/** The physical port of the history. Adapters implement it; the history never chooses or constructs one. */
export interface HistoryStore {
  /** The latest durable commit, or undefined for an empty history. */
  tip(): Address | undefined
  /** The canonical bytes of a stored block, or undefined when it is not stored. */
  read(address: Address): Uint8Array | undefined
  /** Stores the blocks, then the commit, and moves the tip to the commit, all or nothing.
   * The blocks are durable before the commit, and the commit before this returns.
   * When the tip is not `expected`, nothing is written and the answer is false. */
  write(expected: Address | undefined, blocks: readonly Block[], commit: Block): boolean
  /** Every stored address. Maintenance only (collection, scrub, index rebuild), never meaning. */
  addresses(): Iterable<Address>
  close(): void
}
