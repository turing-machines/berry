import { toolName } from '../../core/block.ts'
import { invariant } from '../../core/fault.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { inputObject, inputSchema, parseHead } from './shared.ts'

export const closeTool: SystoolEntry = Object.freeze({
  contract: Object.freeze({
    name: toolName('sys_close'),
    description: 'Close one open LLM Head, fence late work and preserve its immutable trajectory and queued inputs for inspection. The operation terminalizes other unfinished calls on that Head and does not delete blocks. It cannot close a Head that owns an active persistent process; stop that ProcessId first.',
    input: inputSchema({ head: { type: 'string', description: 'Open HeadName.' } }, ['head']),
    targets: [],
    success: 'closed',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['head'])
    const name = parseHead(input.head)
    const head = await context.head(name)
    invariant(head !== undefined && head.status === 'open', 'head_unavailable')
    return Object.freeze({})
  },
  async handle(context) {
    const head = parseHead(inputObject(context.input, ['head']).head)
    const target = await context.headState(head)
    invariant(target !== undefined && target.status === 'open', 'head_unavailable')
    return Object.freeze({
      result: { closed: head },
      ...(head === context.head.name
        ? { closeSource: true }
        : { headChanges: [{ name: head, close: true }] }),
    })
  },
})
