import { toolName } from '../../core/block.ts'
import { IndeterminateError, invariant } from '../../core/fault.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { ADDRESS_SCHEMA, inputObject, inputSchema, parseProcess, pin } from './shared.ts'

export const stdinTool: SystoolEntry = Object.freeze({
  requires: 'computer',
  contract: Object.freeze({
    name: toolName('sys_stdin'),
    description: 'Materialize one addressed text, JSON or blob block and write all resulting bytes to one active ProcessId stdin. Omit at to use assistant content emitted earlier in the same output. This operation does not signal EOF, read output or target a Head; uncertain or partial writes are not reported as success.',
    input: inputSchema({
      process: { type: 'string', description: 'Active ProcessId returned by sys_exec.' },
      at: { ...ADDRESS_SCHEMA, description: 'BlockAddress to materialize; omission selects current assistant content.' },
    }, ['process']),
    targets: [{ field: 'at', source: 'at', optional: true, default: 'assistant' as const }],
    success: 'written',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['process', 'at'])
    const process = parseProcess(input.process)
    invariant(context.active(process), 'process_unavailable')
    return Object.freeze({ at: await pin(context, input.at, true) })
  },
  async handle(context) {
    const process = parseProcess(inputObject(context.input, ['process', 'at']).process)
    const bytes = await context.materialize(context.targets.at!)
    let written: number
    try {
      written = await context.stdin(process, bytes)
    } catch {
      throw new IndeterminateError('stdin_write_uncertain')
    }
    if (written !== bytes.byteLength) throw new IndeterminateError('partial_stdin_write', { written })
    return Object.freeze({ result: { written } })
  },
})
