import { toolName } from '../../core/block.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { ADDRESS_SCHEMA, inputObject, inputSchema, pin, strings } from './shared.ts'

export const execTool: SystoolEntry = Object.freeze({
  requires: 'computer',
  contract: Object.freeze({
    name: toolName('sys_exec'),
    description: 'Start an addressed program as a persistent Computer process and return its runtime ProcessId. The target must be a blob or a one-text-part message containing a shebang program, either directly or as one Markdown program fence with optional surrounding prose; optional args are passed unchanged. Stdout, stderr and exit become durable process records delivered to the launching Head, while stdin and lifecycle use sys_stdin and sys_stop.',
    input: inputSchema({
      at: ADDRESS_SCHEMA,
      args: { type: 'array', items: { type: 'string' }, description: 'Program arguments.' },
    }, ['at']),
    targets: [{ field: 'at', source: 'at' }],
    success: 'process',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['at', 'args'])
    strings(input.args)
    return Object.freeze({ at: await pin(context, input.at, false) })
  },
  async handle(context) {
    const input = inputObject(context.input, ['at', 'args'])
    const program = await context.program(context.targets.at!)
    const process = await context.exec(program, strings(input.args))
    return Object.freeze({ result: { process } })
  },
})
