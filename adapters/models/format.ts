import { hasKeys, isObject } from '../../utils/object.ts'
import { encode, type Json } from '../../machine/memory/value.ts'
import { validateValue, type Schema, type ToolDefinition } from '../../machine/control/tool-definition.ts'
import type { GenerationResult } from '../../machine/models/generation.ts'

// Both HTTP protocols require object-shaped tool arguments and JSON output.
// These envelopes are reversible transport forms, not routine parameters.
export function toolSchema(tool: ToolDefinition): Schema {
  return tool.input?.type === 'object' ? tool.input : { type: 'object', properties: { input: tool.input ?? { type: 'string' } },
    required: tool.input === undefined ? [] : ['input'], additionalProperties: false }
}

export function toolCall(id: string, name: string, tools: readonly ToolDefinition[],
  input: () => Json | undefined): GenerationResult['calls'][number] {
  const tool = tools.find(tool => tool.name === name)
  if (!tool) return { id, name, error: 'Tool was not executed: the name was not offered. Use an offered tool.' }
  try {
    let args = input()
    if (tool.input?.type !== 'object') {
      if (!isObject(args) || Object.keys(args).some(k => k !== 'input')) throw new Error('Expected an object with only the input field')
      args = (args as Record<string, Json>).input
    }
    return { id, name, ...(args === undefined ? {} : { args }) }
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'Expected valid JSON' : error instanceof Error ? error.message : 'Invalid arguments'
    return { id, name, error: `Tool was not executed: ${reason}. Correct the arguments to match the offered schema.` }
  }
}

export function outputSchema(schema: Schema): Schema {
  return schema.type === 'object' ? schema : { type: 'object', properties: { result: schema }, required: ['result'], additionalProperties: false }
}

export function outputText(text: string, schema: Schema): string {
  try {
    const parsed = JSON.parse(text) as Json
    if (schema.type === 'object') { validateValue(parsed, schema); return encode(parsed) }
    if (!isObject(parsed) || !hasKeys(parsed, ['result'])) throw new Error('Expected an object containing only result')
    validateValue(parsed.result, schema)
    return encode(parsed.result)
  } catch (error) {
    throw new Error(`Model output does not satisfy the requested schema: ${error instanceof SyntaxError ? 'Expected valid JSON' : (error as Error).message}`)
  }
}

export function inputText(input: Json): string {
  return typeof input === 'string' && input !== '' ? input : encode(input)
}
