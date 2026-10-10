import {utf8Length} from '../../utils/utf8.ts'
import type {Tool} from '../control/tool.ts'
import {validateValue} from '../control/tool-definition.ts'
import {immutable, type Json} from '../memory/value.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {ModelConstraintError} from './constraints.ts'

// A space identifies a supplier-declared compatible pipeline, not an endpoint,
// credential or merely a vector shape. Retained indexes must keep this value.
export type EmbeddingSpec = Readonly<{space: string; dimensions: number; normalization: 'none' | 'l2';
  purposes: readonly ('query' | 'document')[]; max_inputs: number; max_input_bytes: number}>
export type EmbeddingInput = Readonly<{space: string; purpose: 'query' | 'document'; texts: readonly string[]}>
export interface Embedding extends Tool {
  readonly admission?: Json | undefined
  prepare(input: EmbeddingInput, settings: Readonly<Record<string, Json>>): Json
}

export const embeddingInputSchema = Object.freeze({type: 'object' as const, properties: {
  space: {type: 'string' as const, description: 'Exact space from the selected descriptor, or the space retained with the index. Never replace an existing index space just to pass admission.'},
  purpose: {type: 'string' as const, enum: ['query', 'document'], description: 'Query for search input; document for indexed material. The supplier applies the declared purpose-specific preprocessing.'},
  texts: {type: 'array' as const, items: {type: 'string' as const}, description: 'Original nonempty texts in result order. Segment large documents explicitly before calling; no silent truncation or batch splitting.'},
}, required: ['space', 'purpose', 'texts'], additionalProperties: false})

export function validateEmbeddingSpec(value: unknown): asserts value is EmbeddingSpec {
  if (!isObject(value) || !hasKeys(value, ['space', 'dimensions', 'normalization', 'purposes', 'max_inputs', 'max_input_bytes'])
    || typeof value.space !== 'string' || !value.space.trim() || value.space.length > 1024
    || typeof value.normalization !== 'string' || !['none', 'l2'].includes(value.normalization)
    || ![value.dimensions, value.max_inputs, value.max_input_bytes].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0)
    || !Array.isArray(value.purposes) || !value.purposes.length || new Set(value.purposes).size !== value.purposes.length
    || value.purposes.some(p => !['query', 'document'].includes(p))) throw new Error('Invalid finite embedding declaration')
}

export function prepareEmbeddingInput(input: EmbeddingInput, spec: EmbeddingSpec): EmbeddingInput {
  validateValue(input, embeddingInputSchema)
  const problem = input.space !== spec.space ? 'The requested space differs from this model pipeline. Select the original compatible resource or rebuild the index explicitly.'
    : !spec.purposes.includes(input.purpose) ? 'This resource does not support the requested input purpose.'
    : !input.texts.length || input.texts.length > spec.max_inputs ? 'The batch is empty or exceeds max_inputs. Partition it explicitly in the composition.'
    : input.texts.some(text => !text.length) ? 'Every embedding input must be nonempty.'
    : utf8Length(input.texts.join('')) > spec.max_input_bytes ? 'The batch exceeds max_input_bytes. Segment it explicitly; input is never truncated.' : undefined
  if (problem) throw new ModelConstraintError({error: {type: 'embedding_constraints', message: problem + ' No model request was dispatched.',
    expected: spec, observed: {space: input.space, purpose: input.purpose, inputs: input.texts.length}}})
  return immutable(input)
}

export function validateEmbeddingVectors(vectors: unknown, count: number, spec: Pick<EmbeddingSpec, 'dimensions' | 'normalization'>): asserts vectors is readonly (readonly number[])[] {
  if (!Array.isArray(vectors) || vectors.length !== count || vectors.some(vector => !Array.isArray(vector)
    || vector.length !== spec.dimensions || vector.some(n => typeof n !== 'number' || !Number.isFinite(n))
    || spec.normalization === 'l2' && Math.abs(vector.reduce((norm: number, n: number) => Math.hypot(norm, n), 0) - 1) > 0.001))
    throw new Error('Returned embeddings do not satisfy the declared count, dimensions, finite values or normalization')
}
