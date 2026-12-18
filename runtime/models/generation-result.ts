import {isObject} from '../../utils/object.ts'
import type {Value} from '../memory/value.ts'
import {Contract, type Schema} from '../linking/contract.ts'
import {isTokenUsageSchema, tokenUsage, tokenUsageSchema, type TokenUsage} from './usage.ts'
import {toolCallSchema, type ToolCall} from './tool-result.ts'

export const invalidOutputSchema = 'invalid_output_schema'
export const outputLengthExceeded = 'output_length_exceeded'
export const unofferedTool = 'unoffered_tool'
export const requestBytesExceeded = {error: 'request_bytes_exceeded',
  message: 'The request exceeds the provider byte limit. Shorten the input or reduce the attached media.'} as const

export function inputOverflow(error: Value | undefined) {
  if (error === requestBytesExceeded.error) return 'bytes'
  if (error === 'context_length_exceeded') return 'tokens'
}

export type Pressure = NonNullable<ReturnType<typeof inputOverflow>>

// The provider rejected the buffered answer before it became a routine result.
export function invalidFinalAnswer(error: Value | undefined): error is typeof invalidOutputSchema | 'invalid_output_json' | 'invalid_output_envelope' {
  return error === invalidOutputSchema || error === 'invalid_output_json' || error === 'invalid_output_envelope'
}

// Provider state stays opaque. Only the selected adapter interprets it; signed
// response data survives tool waits without becoming a kernel continuation.
export type GenerationResult = Readonly<{content: Value; calls: readonly ToolCall[];
  state: Value; usage: TokenUsage | null; inputCapacity?: number}>

export const generationResultSchema: Schema = {
  type: 'object', additionalProperties: false, required: ['content', 'calls', 'state', 'usage'],
  properties: {content: {}, state: {}, inputCapacity: {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER}, usage: tokenUsageSchema, calls: {type: 'array', items: toolCallSchema}},
}
// History identifies the generation envelope by its stable structural invariants.
// A supplier's argument schemas and optional measurements cannot alter identification.
export function isGenerationOutput(schema: Schema): boolean {
  const required = generationResultSchema.required as readonly string[]
  const properties = schema.properties
  if (schema.type !== 'object' || !Array.isArray(schema.required) || schema.required.length !== required.length
    || !required.every(key => (schema.required as readonly Value[]).includes(key)) || !isObject(properties)) return false
  return isObject(properties.content) && isObject(properties.state)
    && isObject(properties.calls) && properties.calls.type === 'array'
    && isTokenUsageSchema(properties.usage)
}

const contract = new Contract({output: generationResultSchema}, 8192)

export function readGenerationResult(value: Value): GenerationResult {
  contract.output(value)
  const result = value as GenerationResult
  tokenUsage(result.usage)
  if (new Set(result.calls.map(call => call.id)).size !== result.calls.length) throw new Error('Duplicate tool request identity')
  return result
}
