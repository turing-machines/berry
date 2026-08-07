import { toolName } from '../../core/block.ts'
import { validateKnownBinding } from '../../core/binding-view.ts'
import { parseBindingRecord } from '../../core/message.ts'
import type { SystoolEntry } from '../systool-table.ts'
import { ADDRESS_SCHEMA, inputObject, inputSchema, pin } from './shared.ts'

const TOOL_DESCRIPTOR = Object.freeze({
  type: 'object',
  description: 'User-tool descriptor used when key is tools/<name>.',
  properties: {
    description: { type: 'string', description: 'When and why the model should call the tool.' },
    input: { type: 'object', description: 'JSON Schema for the tool arguments.' },
  },
  required: ['description', 'input'],
})

const BINDING_VALUE = Object.freeze({
  description: 'Optional inline JSON to bind; null clears the key. For tools/<name>, choose the first object shape. The implementation address is the separate top-level at field.',
  anyOf: [
    TOOL_DESCRIPTOR,
    { type: 'object', description: 'Inline JSON object for a non-tool binding.' },
    { type: 'array' },
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'null' },
  ],
  examples: [{
    description: 'Perform <operation>',
    input: {
      type: 'object',
      properties: { '<field>': { type: 'string' } },
      required: ['<field>'],
      additionalProperties: false,
    },
  }],
})

export const bindTool: SystoolEntry = Object.freeze({
  contract: Object.freeze({
    name: toolName('sys_bind'),
    description: 'Append one trajectory-local Binding update used by later Steps on this Head. A binding may hold inline JSON, a BlockAddress, or both; value null clears the key. Known keys project prefix content, user tools, the Window boundary or LLM configuration, while other keys remain inert stored state. To declare a user tool, set key to tools/<name>, set value to an object containing a description string and an input JSON Schema object, and pass the implementation BlockAddress in the separate top-level at field. Never put at or name inside the descriptor. A successful tools/* binding only declares the tool; verify it in the next pass by calling that ToolName directly before claiming completion.',
    input: inputSchema({
      key: { type: 'string', description: 'BindingKey. Known projections include prefix/*, tools/*, window/after and llm/config.' },
      value: BINDING_VALUE,
      at: {
        ...ADDRESS_SCHEMA,
        description: 'Top-level BlockAddress stored beside key and value. For tools/<name>, this points to the implementation. Never place at inside value.',
      },
    }, ['key']),
    targets: [{ field: 'at', source: 'at', optional: true }],
    success: 'binding',
  }),
  async admit(context) {
    const input = inputObject(context.input, ['key', 'value', 'at'])
    const binding = parseBindingRecord(input)
    validateKnownBinding(binding)
    return binding.at === undefined ? Object.freeze({}) : Object.freeze({ at: await pin(context, input.at, false) })
  },
  async handle(context) {
    const binding = parseBindingRecord(inputObject(context.input, ['key', 'value', 'at']))
    return Object.freeze({ result: { binding } })
  },
})
