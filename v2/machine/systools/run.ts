import { bindingKey, headName, MESSAGE, toolName } from '../../core/block.ts'
import { invariant } from '../../core/fault.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { ADDRESS_SCHEMA, inputObject, inputSchema, pin } from './shared.ts'

export const runTool: SystoolEntry = Object.freeze({
  contract: Object.freeze({
    name: toolName('sys_run'),
    description: 'Start one addressed system, user or assistant message as the standing prompt of a new independent LLM Head. The new Head inherits trajectory-local bindings, begins its visible Window after the creation site and may receive one optional input block. This operation never executes Computer code.',
    input: inputSchema({
      at: ADDRESS_SCHEMA,
      input: { ...ADDRESS_SCHEMA, description: 'Optional first input block for the new Head.' },
      name: { type: 'string', description: 'Optional durable HeadName; otherwise one is derived from this call.' },
    }, ['at']),
    targets: [
      { field: 'at', source: 'at' },
      { field: 'input', source: 'input', optional: true },
    ],
    success: 'head',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['at', 'input', 'name'])
    const targets: Record<string, Awaited<ReturnType<typeof pin>>> = {
      at: await pin(context, input.at, false),
    }
    if (input.input !== undefined) targets.input = await pin(context, input.input, false)
    if (input.name !== undefined) {
      invariant(typeof input.name === 'string', 'invalid_head_name')
      const name = headName(input.name)
      invariant(await context.head(name) === undefined, 'head_name_used')
    }
    return Object.freeze(targets)
  },
  async handle(context) {
    const input = inputObject(context.input, ['at', 'input', 'name'])
    const entry = await context.block(context.targets.at!)
    invariant(entry.type === MESSAGE, 'run_requires_message')
    const message = decodeMessage(entry.payload)
    invariant(message.role === 'system' || message.role === 'user' || message.role === 'assistant', 'run_requires_content_message')
    const name = input.name === undefined
      ? headName(`head/${context.call.id}`)
      : headName(input.name as string)
    invariant(await context.headState(name) === undefined, 'head_name_used')

    const entryCall = createMessageBlock({
      role: 'tool_call',
      tool: toolName('sys_bind'),
      input: { key: bindingKey('prefix/task/entry'), at: { block: entry.id } },
      targets: { at: entry.id },
    }, context.provenance, context.call.id)
    const entryResult = createMessageBlock(decodeMessage({
      role: 'tool_result',
      call: entryCall.id,
      status: 'ok',
      binding: { key: bindingKey('prefix/task/entry'), at: { block: entry.id } },
    }), context.provenance, entryCall.id)
    const floorCall = createMessageBlock({
      role: 'tool_call',
      tool: toolName('sys_bind'),
      input: { key: bindingKey('window/after'), at: { block: entryResult.id } },
      targets: { at: entryResult.id },
    }, context.provenance, entryResult.id)
    const floorResult = createMessageBlock(decodeMessage({
      role: 'tool_result',
      call: floorCall.id,
      status: 'ok',
      binding: { key: bindingKey('window/after'), at: { block: entryResult.id } },
    }), context.provenance, floorCall.id)

    const create = {
      name,
      tip: floorResult.id,
      epoch: 0,
      status: 'open' as const,
      inputQueue: context.targets.input === undefined ? [] : [context.targets.input],
    }
    return Object.freeze({
      result: { head: name },
      blocks: [entryCall, entryResult, floorCall, floorResult],
      headChanges: [{
        name,
        create,
      }],
    })
  },
})
