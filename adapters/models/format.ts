import { hasKeys, isObject } from '../../utils/object.ts'
import { encode, type Json } from '../../machine/memory/value.ts'
import { validateInput, validateValue, type Schema, type ToolDefinition } from '../../machine/control/tool-definition.ts'

// Both HTTP protocols require object-shaped tool arguments and JSON output.
// These envelopes are reversible transport forms, not routine parameters.
export function toolSchema(tool: ToolDefinition): Schema {
  return tool.input?.type === 'object' ? tool.input : { type: 'object', properties: { input: tool.input ?? { type: 'string' } },
    required: tool.input === undefined ? [] : ['input'], additionalProperties: false }
}

export function toolArgs(tool: ToolDefinition, value: Json | undefined): Json | undefined {
  let args = value
  if (tool.input?.type !== 'object') {
    if (!isObject(args) || Object.keys(args).some(k => k !== 'input')) throw new Error('Invalid tool argument envelope')
    args = (args as Record<string, Json>).input
  }
  validateInput(tool, args)
  return args
}

export function outputSchema(schema: Schema): Schema {
  return { type: 'object', properties: { result: schema }, required: ['result'], additionalProperties: false }
}

export function outputText(text: string, schema: Schema): string {
  const wrapped = JSON.parse(text) as Record<string, Json>
  if (!wrapped || !hasKeys(wrapped, ['result'])) throw new Error('Invalid output envelope')
  validateValue(wrapped.result, schema)
  return encode(wrapped.result)
}

export function inputText(input: Json | undefined): string {
  return input === undefined ? 'Execute the supplied instructions. No invocation argument was provided.'
    : input === '' ? 'Execute the supplied instructions. The invocation argument is an empty string.'
      : typeof input === 'string' ? input : encode(input)
}
