import { toolName } from '../../core/block.ts'
import { invariant } from '../../core/fault.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { ADDRESS_SCHEMA, inputObject, inputSchema, parseHead, pin } from './shared.ts'

export const sendTool: SystoolEntry = Object.freeze({
  contract: Object.freeze({
    name: toolName('sys_send'),
    description: 'Resolve one block and append its BlockId to another open Head FIFO without copying content or merging trajectories immediately. Omit at to send assistant content emitted earlier in the same output. Success confirms enqueue only; the target consumes the block at its next Step boundary.',
    input: inputSchema({
      to: { type: 'string', description: 'Target HeadName.' },
      at: { ...ADDRESS_SCHEMA, description: 'BlockAddress to send; omission selects current assistant content.' },
    }, ['to']),
    targets: [{ field: 'at', source: 'at', optional: true, default: 'assistant' as const }],
    success: 'enqueued',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['to', 'at'])
    const to = parseHead(input.to)
    const head = await context.head(to)
    invariant(head !== undefined && head.status === 'open', 'target_head_unavailable')
    return Object.freeze({ at: await pin(context, input.at, true) })
  },
  async handle(context) {
    const input = inputObject(context.input, ['to', 'at'])
    const head = parseHead(input.to)
    const block = context.targets.at!
    const target = await context.headState(head)
    invariant(target !== undefined && target.status === 'open', 'target_head_unavailable')
    return Object.freeze({
      result: { enqueued: { head, block } },
      headChanges: [{ name: head, enqueue: [block] }],
    })
  },
})
