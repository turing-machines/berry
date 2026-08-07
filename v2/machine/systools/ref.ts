import { refName, toolName } from '../../core/block.ts'
import { invariant } from '../../core/fault.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { ADDRESS_SCHEMA, inputObject, inputSchema, pin } from './shared.ts'

export const refTool: SystoolEntry = Object.freeze({
  contract: Object.freeze({
    name: toolName('sys_ref'),
    description: 'Set or clear one store-wide durable RefName without changing any block. Pass at to resolve and assign a block, pass null to clear the Ref, or omit at to pin the exact assistant content emitted in this output. Omission does not interpret, extract or rewrite that content: narration is pinned as narration, while a Computer program must itself begin with #!. Success returns the exact applied name and pinned target.',
    input: inputSchema({
      name: { type: 'string', description: 'Durable RefName.' },
      at: { description: 'BlockAddress to assign; null clears the Ref; omission pins the exact current assistant content unchanged.', oneOf: [ADDRESS_SCHEMA, { type: 'null' }] },
    }, ['name']),
    targets: [{ field: 'at', source: 'at', optional: true, default: 'assistant' as const }],
    success: 'ref',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['name', 'at'])
    invariant(typeof input.name === 'string', 'invalid_ref_name')
    refName(input.name)
    if (input.at === null) return Object.freeze({})
    return Object.freeze({ at: await pin(context, input.at, true) })
  },
  async handle(context) {
    const input = inputObject(context.input, ['name', 'at'])
    const name = refName(input.name as string)
    const block = input.at === null ? null : context.targets.at!
    return Object.freeze({ result: { ref: { name, block } }, applyRef: true })
  },
})
