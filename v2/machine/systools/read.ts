import { toolName } from '../../core/block.ts'
import { invariant } from '../../core/fault.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { ADDRESS_SCHEMA, inputObject, inputSchema, pin } from './shared.ts'

export const readTool: SystoolEntry = Object.freeze({
  contract: Object.freeze({
    name: toolName('sys_read'),
    description: 'Resolve one BlockAddress at call admission and return that exact immutable block as a pinned block part. A BlockId stays fixed; a Ref is followed once and then pinned. This operation does not walk a Head, expand a trajectory, read Computer I/O or mutate state.',
    input: inputSchema({ at: ADDRESS_SCHEMA }, ['at']),
    targets: [{ field: 'at', source: 'at' }],
    success: 'parts',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['at'])
    invariant(Object.hasOwn(input, 'at'), 'missing_read_address')
    return Object.freeze({ at: await pin(context, input.at, false) })
  },
  async handle(context) {
    await context.block(context.targets.at!)
    return Object.freeze({ result: { parts: [{ kind: 'block', block: context.targets.at! }] } })
  },
})
