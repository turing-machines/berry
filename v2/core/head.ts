import { blockId, headName, type BlockId, type HeadName } from './block.ts'
import { invariant } from './fault.ts'

export type HeadStatus = 'open' | 'closed'

export type HeadState = Readonly<{
  name: HeadName
  tip: BlockId
  epoch: number
  status: HeadStatus
  inputQueue: readonly BlockId[]
}>

export type HeadAdvance = Readonly<{
  expectedTip: BlockId
  expectedEpoch: number
  nextTip: BlockId
  dequeueCount: number
}>

export type HeadChange = Readonly<{
  name: HeadName
  create?: HeadState
  advance?: HeadAdvance
  enqueue?: readonly BlockId[]
  interrupt?: boolean
  close?: boolean
}>

export function headState(value: HeadState): HeadState {
  headName(value.name)
  blockId(value.tip)
  invariant(Number.isSafeInteger(value.epoch) && value.epoch >= 0, 'invalid_head_epoch')
  invariant(value.status === 'open' || value.status === 'closed', 'invalid_head_status')
  const queue = Object.freeze(value.inputQueue.map(blockId))
  return Object.freeze({ ...value, inputQueue: queue })
}

export class Head {
  readonly state: HeadState

  constructor(state: HeadState) {
    this.state = headState(state)
  }

  apply(change: HeadChange): HeadState {
    invariant(change.name === this.state.name, 'head_name_mismatch')
    invariant(change.create === undefined, 'head_already_exists')
    invariant(this.state.status === 'open', 'head_closed')
    invariant(!(change.interrupt === true && change.advance !== undefined), 'interrupt_advance_conflict')

    let tip = this.state.tip
    let epoch = this.state.epoch
    let queue = [...this.state.inputQueue]

    if (change.advance !== undefined) {
      const advance = change.advance
      invariant(advance.expectedTip === tip && advance.expectedEpoch === epoch, 'head_conflict')
      invariant(Number.isSafeInteger(advance.dequeueCount) && advance.dequeueCount >= 0, 'invalid_dequeue_count')
      invariant(advance.dequeueCount <= queue.length, 'dequeue_overflow')
      tip = blockId(advance.nextTip)
      queue = queue.slice(advance.dequeueCount)
    }

    if (change.enqueue !== undefined) queue.push(...change.enqueue.map(blockId))

    if (change.interrupt === true || change.close === true) {
      invariant(epoch < Number.MAX_SAFE_INTEGER, 'head_epoch_overflow')
      epoch += 1
    }

    return headState({
      name: this.state.name,
      tip,
      epoch,
      status: change.close === true ? 'closed' : 'open',
      inputQueue: queue,
    })
  }

  static create(change: HeadChange): HeadState {
    invariant(change.create !== undefined, 'missing_head_create')
    invariant(change.advance === undefined && change.enqueue === undefined && change.interrupt !== true && change.close !== true, 'mixed_head_create')
    invariant(change.create.name === change.name, 'head_name_mismatch')
    invariant(change.create.status === 'open' && change.create.epoch === 0, 'invalid_head_create')
    return headState(change.create)
  }
}
