import { blockAddress } from '../core/address.ts'
import type { Block, BlockId, HeadName, RefName } from '../core/block.ts'
import { invariant } from '../core/fault.ts'
import { Head, type HeadChange, type HeadState } from '../core/head.ts'
import type { RecordSnapshot, RecordStore } from '../ports/record-store.ts'

export class StepView {
  readonly snapshot: RecordSnapshot
  private readonly records: RecordStore
  private readonly blocks = new Map<BlockId, Block>()
  private readonly refs = new Map<RefName, BlockId | null>()
  private readonly heads = new Map<HeadName, HeadState>()
  private readonly predictedHeads = new Map<HeadName, HeadState>()

  constructor(records: RecordStore, snapshot: RecordSnapshot) {
    this.records = records
    this.snapshot = snapshot
  }

  addBlocks(blocks: readonly Block[]): void {
    for (const block of blocks) this.blocks.set(block.id, block)
  }

  applyRef(name: RefName, block: BlockId | null): void {
    this.refs.set(name, block)
  }

  async block(id: BlockId): Promise<Block | undefined> {
    return this.blocks.get(id) ?? this.records.getBlock(this.snapshot, id)
  }

  async requireBlock(id: BlockId): Promise<Block> {
    const block = await this.block(id)
    invariant(block !== undefined, 'missing_block', id)
    return block
  }

  async resolve(value: unknown): Promise<BlockId> {
    const address = blockAddress(value)
    if ('block' in address) {
      await this.requireBlock(address.block)
      return address.block
    }
    if (this.refs.has(address.ref)) {
      const target = this.refs.get(address.ref)
      invariant(target !== null && target !== undefined, 'missing_ref', address.ref)
      return target
    }
    const state = await this.records.getRef(this.snapshot, address.ref)
    invariant(state !== undefined, 'missing_ref', address.ref)
    return state.block
  }

  async head(name: HeadName): Promise<HeadState | undefined> {
    return this.predictedHeads.get(name) ?? this.committedHead(name)
  }

  async committedHead(name: HeadName): Promise<HeadState | undefined> {
    return this.heads.get(name) ?? this.records.getHead(this.snapshot, name)
  }

  async predictHead(state: HeadState): Promise<void> {
    invariant(await this.head(state.name) === undefined, 'head_name_used')
    this.predictedHeads.set(state.name, state)
  }

  async applyHeads(changes: readonly HeadChange[]): Promise<void> {
    for (const change of changes) {
      const prior = await this.committedHead(change.name)
      const next = prior === undefined ? Head.create(change) : new Head(prior).apply(change)
      this.heads.set(change.name, next)
      this.predictedHeads.delete(change.name)
    }
  }
}
