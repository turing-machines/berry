import {Contract, type ContractDefinition, type Schema} from '../linking/contract.ts'
import {capture, type Value} from '../memory/value.ts'
import {tokenUsage, tokenUsageSchema, type TokenUsage} from './usage.ts'

// Space is a supplier-declared pipeline identity. Equal dimensions alone never
// authorize mixing vectors from different models or preprocessing pipelines.
export type EmbeddingSpec = Readonly<{space: string; dimensions: number; normalization: 'none' | 'l2';
  maxInputs: number; maxInputBytes: number}>
type EmbeddingInput = Readonly<{space: string; texts: readonly string[]}>
export type EmbeddingResult = Readonly<{space: string; vectors: readonly (readonly number[])[];
  usage: TokenUsage | null}>

export const embeddingSpec: Schema = {type: 'object', additionalProperties: false,
  required: ['space', 'dimensions', 'normalization', 'maxInputs', 'maxInputBytes'], properties: {
    space: {type: 'string', minLength: 1, maxLength: 1024}, dimensions: {type: 'integer', minimum: 1, maximum: 65536},
    normalization: {enum: ['none', 'l2']}, maxInputs: {type: 'integer', minimum: 1, maximum: 2048},
    maxInputBytes: {type: 'integer', minimum: 1, maximum: 16777216},
  }}
const declaration = new Contract({input: embeddingSpec}, 8192)

export class Embedding {
  readonly spec: EmbeddingSpec
  readonly contract: Contract

  constructor(input: EmbeddingSpec) {
    const spec = capture(input, 8192) as EmbeddingSpec
    declaration.input(spec)
    if (spec.dimensions * spec.maxInputs > 1048576) throw new Error('Embedding batch exceeds vector capacity')
    this.spec = spec
    const definition: ContractDefinition = {
      description: 'Embed original texts in order into the exact declared space. Input is never truncated or split automatically.',
      input: {type: 'object', additionalProperties: false, required: ['space', 'texts'], properties: {
        space: {const: spec.space}, texts: {type: 'array', minItems: 1, maxItems: spec.maxInputs,
          items: {type: 'string', minLength: 1}},
      }},
      output: {type: 'object', additionalProperties: false, required: ['space', 'vectors', 'usage'], properties: {
        space: {const: spec.space}, vectors: {type: 'array', minItems: 1, maxItems: spec.maxInputs,
          items: {type: 'array', minItems: spec.dimensions, maxItems: spec.dimensions, items: {type: 'number'}}},
        usage: tokenUsageSchema,
      }},
    }
    this.contract = new Contract(definition, 8192)
    Object.freeze(this)
  }

  input(value: Value): EmbeddingInput {
    this.contract.input(value)
    const input = value as EmbeddingInput
    if (input.texts.reduce((bytes, text) => bytes + Buffer.byteLength(text, 'utf8'), 0) > this.spec.maxInputBytes) {
      throw new Error('Embedding input exceeds byte capacity')
    }
    return input
  }

  result(value: Value, count: number): EmbeddingResult {
    this.contract.output(value)
    const result = value as EmbeddingResult
    if (result.vectors.length !== count || result.vectors.some(vector => vector.some(n => !Number.isFinite(n))
      || this.spec.normalization === 'l2' && Math.abs(vector.reduce((norm, n) => Math.hypot(norm, n), 0) - 1) > 0.001)) {
      throw new Error('Embedding result violates vector count or normalization')
    }
    tokenUsage(result.usage)
    return result
  }
}
