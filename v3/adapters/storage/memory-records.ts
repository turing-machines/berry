import type { BlockId } from "../../core/codec.ts"
import type { HeadName, RefName } from "../../core/names.ts"
import type { Block } from "../../core/block.ts"
import type { HeadState } from "../../core/head.ts"
import type { RefState } from "../../core/ref.ts"
import type { RecordCommit, RecordSnapshot, RecordStore } from "../../ports/record-store.ts"
import { StorageState } from "./state.ts"

/**
 * Ephemeral RecordStore: the storage-law engine with no persistence. Passes
 * the same contract suite as every other adapter (§3 storage law on adapter
 * equivalence); used for ephemeral machines and scenario tests.
 */
export class MemoryRecords implements RecordStore {
  private readonly state = new StorageState()
  private queue: Promise<void> = Promise.resolve()

  async snapshot(): Promise<RecordSnapshot> {
    return this.state.snapshotNow()
  }

  async getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined> {
    return this.state.getBlockAt(at, id)
  }

  async getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined> {
    return this.state.getRefAt(at, name)
  }

  async getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined> {
    return this.state.getHeadAt(at, name)
  }

  async *listHeads(at: RecordSnapshot): AsyncIterable<HeadState> {
    for (const state of this.state.listHeadsAt(at)) yield state
  }

  commit(change: RecordCommit): Promise<void> {
    // Serialized so concurrent commits validate against settled state.
    const run = this.queue.then(async () => {
      const delta = await this.state.prepare(change)
      this.state.apply(delta)
    })
    this.queue = run.catch(() => undefined)
    return run
  }
}
