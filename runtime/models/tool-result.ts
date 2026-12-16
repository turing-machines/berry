import {outcomeSchema, type Outcome} from '../control/outcome.ts'
import type {Operation, Schema} from '../linking/contract.ts'
import {valuePageBytes, type Value} from '../memory/value.ts'
import {isReference, referenceSchema} from '../memory/reference.ts'
import {isObject, sameValue} from '../../utils/object.ts'

// Provider-issued identity and arguments. This request has no execution rights;
// admission creates a separate runtime Call with its own accepted identity.
export type ToolCall = Readonly<{id: string; binding: string} & ({input: Value} | {inputError: string})>

export const unavailableTool = 'The proposed tool is unavailable. Use an offered tool or answer from existing results.'

export const toolCallSchema: Schema = {type: 'object', additionalProperties: false,
  required: ['id', 'binding'], oneOf: [{required: ['input']}, {required: ['inputError']}], properties: {
    id: {type: 'string', minLength: 1}, binding: {type: 'string', minLength: 1}, input: {}, inputError: {type: 'string', minLength: 1},
  }}

// Only admitted Calls have IDs. A refused proposal has its position in the
// model Turn and a reason, but cannot be looked up or awaited as a Call.
export type ObservedOutcome = Outcome & Readonly<{partial?: true}>
export type ToolResult = Readonly<{id: string; outcome: ObservedOutcome | null; portMessage?: true}> | Readonly<{id: null; outcome: {status: 'failed'; value: string}}>
export type PendingTool = Readonly<{id: string; binding: string}>
export type CompletedToolResult = Readonly<{id: string; outcome: ObservedOutcome; portMessage?: true}>

const identity = {type: 'string', minLength: 1}
const offset = {type: 'integer', minimum: 0} as const
// Only an offered reader with the native input contract can reopen a receipt.
// A local tool with the same name is insufficient.
export const contextReader = {id: 'context_read',
  input: {type: 'object', additionalProperties: false, not: {required: ['input', 'call']},
    allOf: [{if: {required: ['file']}, then: {maxProperties: 1}}],
    if: {required: ['parent']}, then: {anyOf: [{required: ['input']}, {required: ['call']}]}, properties: {file: referenceSchema, parent: {const: true}, input: {const: true}, call: identity,
    offset, limit: {type: 'integer', minimum: 4, maximum: valuePageBytes}}}} as const

export function canReopenFiles(tools: readonly Operation[]) {
  return tools.some(tool => tool.id === contextReader.id && sameValue(tool.input, contextReader.input))
}

// A bounded observation is distinct even when a tool returns JSON which itself looks like a preview.
const partialOutcomeSchema = {type: 'object', additionalProperties: false, required: ['status', 'partial', 'value'],
  properties: {status: outcomeSchema.properties.status, partial: {const: true}, value: {
    type: 'object', additionalProperties: false, required: ['call', 'bytes', 'preview', 'next'],
    description: 'Partial tool result. When context_read is available, use call and next as its call and offset to read more.',
    properties: {call: identity, bytes: offset, preview: {type: 'string'}, next: {anyOf: [offset, {type: 'null'}]},
      tail: {type: 'object', additionalProperties: false, required: ['offset', 'text'], properties: {offset, text: {type: 'string'}}}}}}} as const
const observed = {oneOf: [outcomeSchema, partialOutcomeSchema]} as const

// Providers replay the same receipt for each proposal, including admission
// while the Call is pending and bounded observations of its eventual outcome.
export function toolResponse(result: ToolResult) {
  return result.outcome ?? {status: 'accepted', callId: result.id}
}

// Inline bytes belong in native media blocks. Only their description counts
// toward tool prose and survives in summaries.
export function describeMedia(value: Value): Value {
  if (!isObject(value) || !Array.isArray(value.parts) || Object.keys(value).length !== 1) return value
  return {parts: value.parts.map(part => {
    if (!isObject(part) || typeof part.raw !== 'string' || typeof part.mediaType !== 'string') return part
    const {raw, ...description} = part
    return {...description, bytes: Buffer.byteLength(raw, 'base64')}
  })}
}

// Only these receipts produce native blocks. A URL in ordinary tool data
// must never turn into a provider fetch.
export function toolMedia(result: ToolResult) {
  if (result.id === null || result.outcome?.status !== 'completed') return
  const receipt = result.outcome.value
  const delivered = result.portMessage && isObject(receipt) && receipt.done === false
  const value = delivered ? receipt.value : receipt
  if (!isObject(value) || !Array.isArray(value.parts) || Object.keys(value).length !== 1) return
  const parts = (value.parts as readonly Value[]).filter((part): part is Record<string, Value> & {mediaType: string} =>
    isObject(part) && typeof part.mediaType === 'string' && (isReference(part.file) || 'raw' in part || !!delivered && 'url' in part))
  if (!parts.length) return
  const description = describeMedia(value)
  return {parts, delivered, description: delivered ? {done: false, value: description} : description}
}

const result = {type: 'object', additionalProperties: false, required: ['id', 'outcome']} as const
const received = {id: identity, portMessage: {const: true}} as const
export const completedToolResultSchema: Schema = {...result, properties: {...received, outcome: observed}}
export const toolResultSchema: Schema = {oneOf: [
  {...result, properties: {...received, outcome: {anyOf: [observed, {type: 'null'}]}}},
  {...result, properties: {id: {type: 'null'}, outcome: {type: 'object', additionalProperties: false, required: ['status', 'value'],
    properties: {status: {const: 'failed'}, value: {type: 'string'}}}}},
]}

// Keep the handle and description outside the native attachment envelope.
export function describeReceipt<R extends ToolResult>(result: R, mode: 'retained' | 'all'): R {
  if (result.id === null || mode === 'retained' && result.portMessage) return result
  const media = toolMedia(result)
  if (!media || mode === 'retained' && !media.parts.every(part => isReference(part.file))) return result
  return {...result, outcome: {status: 'completed', value: {pruned: true, call: result.id, description: media.description}}}
}
