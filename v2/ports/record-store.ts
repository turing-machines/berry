import type { Block, BlockId, HeadName, RefName } from '../core/block.ts'
import type { HeadChange, HeadState } from '../core/head.ts'
import type { RefState } from '../core/ref.ts'

declare const snapshot: unique symbol
export type RecordSnapshot = Readonly<{ readonly [snapshot]: true }>

export type RecordCommit = Readonly<{
  blocks: readonly Block[]
  applyRefs: readonly BlockId[]
  headChanges: readonly HeadChange[]
}>

export interface RecordStore {
  snapshot(): Promise<RecordSnapshot>
  getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined>
  getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined>
  getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined>
  listHeads(at: RecordSnapshot): AsyncIterable<HeadState>
  commit(change: RecordCommit): Promise<void>
}

export function createSnapshot(): RecordSnapshot {
  return Object.freeze({}) as RecordSnapshot
}
