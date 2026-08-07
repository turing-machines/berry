import { toolName } from '../../core/block.ts'
import { IndeterminateError, invariant } from '../../core/fault.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { inputObject, inputSchema, parseProcess } from './shared.ts'

export const stopTool: SystoolEntry = Object.freeze({
  requires: 'computer',
  contract: Object.freeze({
    name: toolName('sys_stop'),
    description: 'Stop one active Computer ProcessId through the configured lifecycle sequence: close stdin, wait, then escalate if required. Success is returned only after the terminal process record is durable; a request whose outcome cannot be established is indeterminate. This operation does not close an LLM Head.',
    input: inputSchema({ process: { type: 'string', description: 'Active ProcessId returned by sys_exec.' } }, ['process']),
    targets: [],
    success: 'stopped',
  }),
  async admit(context) {
    const process = parseProcess(inputObject(context.input, ['process']).process)
    invariant(context.active(process), 'process_unavailable')
    return Object.freeze({})
  },
  async handle(context) {
    const process = parseProcess(inputObject(context.input, ['process']).process)
    try {
      await context.stop(process)
    } catch {
      throw new IndeterminateError('process_stop_uncertain')
    }
    return Object.freeze({ result: { stopped: process } })
  },
})
