import {isObject} from '../../utils/object.ts'
import {immutable} from '../memory/value.ts'
import type {Json} from '../memory/value.ts'
import {validateSchema, validateValue, type Schema} from '../control/tool-definition.ts'
import {validatePort, type PortDefinition} from '../ports/port.ts'
import type {ToolChoiceMode} from './tool-choice.ts'

type Descriptor = Readonly<{
  connection: string
  version: string
  provider: string
  id: string
  input_modalities: readonly string[]
  output_modalities: readonly string[]
  interaction: 'request' | 'stream'
  settings: Schema
  defaults: Readonly<Record<string, Json>>
  pricing: readonly Readonly<{ quantity: string; unit: string; currency: string; amount: string; min_prompt_tokens?: number }>[] | null
  source: string
  observed_at: string
}>
export type GenerationDescriptor = Descriptor & Readonly<{
  operation: 'generation'
  context_length: number
  tools: boolean
  tool_choice?: readonly ToolChoiceMode[]
  structured_output: boolean
  max_output_tokens: number
  port?: PortDefinition
}>
export type ClassificationDescriptor = Descriptor & Readonly<{
  operation: 'classification'; context_length: number; max_input_tokens?: number
}>
export type TranscriptionDescriptor = Descriptor & Readonly<{
  operation: 'transcription'; interaction: 'request'
  audio: Readonly<{encoding: string; sample_rate: number; channels: number; max_samples: number}>
}>
export type ModelDescriptor = GenerationDescriptor | ClassificationDescriptor | TranscriptionDescriptor

export function readModelDescriptor(value: unknown): ModelDescriptor {
  const d = immutable(value) as ModelDescriptor
  if (!isObject(d)
    || !['generation', 'classification', 'transcription'].includes(d.operation)
    || Object.keys(d).some(k => !['connection', 'version', 'provider', 'id', 'operation', 'input_modalities',
      'output_modalities', 'interaction', 'settings', 'defaults', 'pricing', 'source', 'observed_at',
      ...(d.operation === 'generation' ? ['context_length', 'tools', 'tool_choice', 'structured_output', 'max_output_tokens', 'port']
        : d.operation === 'classification' ? ['context_length', 'max_input_tokens'] : ['audio'])].includes(k))
    || ![d.connection, d.version, d.provider, d.id, d.source, d.observed_at].every(s => typeof s === 'string' && s.length > 0)
    || !['request', 'stream'].includes(d.interaction) || !Array.isArray(d.input_modalities) || !Array.isArray(d.output_modalities)
    || !d.input_modalities.length || !d.output_modalities.length
    || ![...d.input_modalities, ...d.output_modalities].every(s => typeof s === 'string' && s.length > 0)) throw new Error('Invalid model descriptor')
  // Current finite text operations require a context window. This is not a
  // universal field imposed on every future model operation (e.g. media IO).
  if ((d.operation === 'generation' || d.operation === 'classification')
    && (!Number.isSafeInteger(d.context_length) || d.context_length < 1)) throw new Error('Invalid model context capacity')
  if (d.operation === 'transcription' && (d.interaction !== 'request' || !isObject(d.audio)
    || Object.keys(d.audio).length !== 4 || typeof d.audio.encoding !== 'string' || !d.audio.encoding.trim()
    || ![d.audio.sample_rate, d.audio.channels, d.audio.max_samples].every(value => Number.isSafeInteger(value) && value > 0)))
    throw new Error('Finite transcription requires its declared audio format and sample capacity')
  validateSchema(d.settings)
  if (d.operation === 'generation' && d.tool_choice !== undefined) {
    validateToolChoiceModes(d.tool_choice, !d.tools)
    if (!d.tools && d.tool_choice.length) throw new Error('Tool choice capabilities require tools')
  }
  if (d.settings.type !== 'object' || d.settings.additionalProperties !== false) throw new Error('Settings must reject unknown fields')
  validateValue(d.defaults, d.settings)
  if (d.operation === 'classification' && d.max_input_tokens !== undefined
    && (!Number.isSafeInteger(d.max_input_tokens) || d.max_input_tokens < 1)) throw new Error('Invalid classification input allowance')
  if (d.interaction === 'stream') {
    if (d.operation !== 'generation' || !d.port) throw new Error('Streaming generation requires a declared port')
    validatePort(d.port)
    if (d.port.input || !d.port.output) throw new Error('Generation streaming requires an output-only port')
  } else if ('port' in d) throw new Error('Finite request connections do not declare a stream port')
  if (d.operation === 'generation' && (typeof d.tools !== 'boolean' || typeof d.structured_output !== 'boolean'
    || !Number.isSafeInteger(d.max_output_tokens) || d.max_output_tokens < 1
    || typeof d.defaults.max_output_tokens !== 'number' || !Number.isSafeInteger(d.defaults.max_output_tokens)
    || d.defaults.max_output_tokens < 1 || d.defaults.max_output_tokens > d.max_output_tokens)) throw new Error('Invalid generation capabilities or default allowance')
  if (d.pricing !== null && (!Array.isArray(d.pricing) || d.pricing.some(rate =>
    !rate || typeof rate.amount !== 'string' || !/^\d+(\.\d+)?$/.test(rate.amount)
    || ![rate.quantity, rate.unit, rate.currency].every(s => typeof s === 'string' && s.length > 0)
    || rate.min_prompt_tokens !== undefined && (!Number.isSafeInteger(rate.min_prompt_tokens) || rate.min_prompt_tokens < 1)
    || Object.keys(rate).some(k => !['quantity', 'unit', 'currency', 'amount', 'min_prompt_tokens'].includes(k))))) throw new Error('Invalid model pricing')
  if (d.pricing && new Set(d.pricing.map(rate => JSON.stringify([rate.quantity, rate.unit, rate.currency, rate.min_prompt_tokens ?? 0]))).size !== d.pricing.length) {
    throw new Error('Duplicate model pricing tier')
  }
  return d
}

export function validateToolChoiceModes(value: unknown, empty = false): asserts value is readonly ToolChoiceMode[] {
  if (!Array.isArray(value) || !empty && !value.length || value.some(mode => !['auto', 'none', 'allowed_tools'].includes(mode))
    || new Set(value).size !== value.length) throw new Error('Invalid tool_choice capabilities')
}
