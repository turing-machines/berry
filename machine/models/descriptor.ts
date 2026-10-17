import {isObject} from '../../utils/object.ts'
import {immutable} from '../memory/value.ts'
import type {Json} from '../memory/value.ts'
import {validateSchema, validateValue, type Schema} from '../control/tool-definition.ts'
import {validatePort, type PortDefinition} from '../ports/port.ts'
import type {ToolChoiceMode} from './tool-choice.ts'
import {validateEmbeddingSpec, type EmbeddingSpec} from './embedding.ts'

type Descriptor = Readonly<{
  connection: string
  version: string
  provider: string
  id: string
  input_modalities: readonly string[]
  output_modalities: readonly string[]
  interaction: 'request' | 'stream' | 'session'
  settings: Schema
  defaults: Readonly<Record<string, Json>>
  pricing: readonly Readonly<{ quantity: string; unit: string; currency: string; amount: string; min_prompt_tokens?: number }>[] | null
  /** Account quota is admitted and settled by the supplying account authority. */
  funding?: 'account-quota'
  source: string
  observed_at: string
}>
export type GenerationDescriptor = Descriptor & Readonly<{
  operation: 'generation'
  interaction: 'request' | 'stream'
  context_length: number
  tools: boolean
  tool_choice?: readonly ToolChoiceMode[]
  structured_output: boolean
  max_output_tokens: number
  port?: PortDefinition
}>
// These bounded profiles permit responses only after a command. Audio formats
// grant no source access; a stream requires an admitted attachment and Usage
// before its first input. Autonomous activity remains outside these profiles.
export type ModelSessionDescriptor = Omit<GenerationDescriptor, 'interaction' | 'port'> & Readonly<{
  interaction: 'session'
  structured_output: false
  port: PortDefinition
  session: Readonly<{trigger: 'explicit' | 'voice_activity'; metering: 'response' | 'turn' | 'session'; max_duration_ms: number; max_responses: number;
    budget?: 'conservative'; continuation?: 'provider_checkpoint'}>
  output_audio?: Readonly<{delivery: 'retained' | 'stream'; encoding: 'pcm_s16le'; sample_rate: number; channels: 1; max_samples: number; max_buffer_samples?: number}>
  input_audio?: Readonly<{delivery?: 'stream'; encoding: 'pcm_s16le'; sample_rate: 48000; channels: 1; max_samples: number}>
}>
export type ClassificationDescriptor = Descriptor & Readonly<{
  operation: 'classification'; context_length: number; max_input_tokens?: number
}>
export type TranscriptionDescriptor = Descriptor & Readonly<{
  operation: 'transcription'; interaction: 'request'
  audio: Readonly<{encoding: string; sample_rate: number; channels: number; max_samples: number}>
}>
export type EmbeddingDescriptor = Descriptor & Readonly<{
  operation: 'embedding'; interaction: 'request'; embedding: EmbeddingSpec
}>
// Finite media operations declare their actual input rather than a fictitious
// conversational context window. Results are ordinary retained Content files.
export type MediaGenerationDescriptor = Descriptor & Readonly<{
  operation: 'image-generation' | 'video-generation'; interaction: 'request'; input: Schema
}>
export type ModelDescriptor = GenerationDescriptor | ModelSessionDescriptor | ClassificationDescriptor | TranscriptionDescriptor | EmbeddingDescriptor | MediaGenerationDescriptor

// Validation is a pure function of an immutable snapshot, so a descriptor that
// every activation shares is validated once per process.
const validated = new WeakSet<object>()

export function readModelDescriptor(value: unknown): ModelDescriptor {
  const d = immutable(value) as ModelDescriptor
  if (validated.has(d)) return d
  if (!isObject(d)
    || !['generation', 'classification', 'transcription', 'embedding', 'image-generation', 'video-generation'].includes(d.operation)
    || Object.keys(d).some(k => !['connection', 'version', 'provider', 'id', 'operation', 'input_modalities',
      'output_modalities', 'interaction', 'settings', 'defaults', 'pricing', 'funding', 'source', 'observed_at',
      ...(d.operation === 'generation' ? ['context_length', 'tools', 'tool_choice', 'structured_output', 'max_output_tokens', 'port', ...(d.interaction === 'session' ? ['session', 'output_audio', 'input_audio'] : [])]
        : d.operation === 'classification' ? ['context_length', 'max_input_tokens'] : d.operation === 'embedding' ? ['embedding']
          : d.operation === 'image-generation' || d.operation === 'video-generation' ? ['input'] : ['audio'])].includes(k))
    || ![d.connection, d.version, d.provider, d.id, d.source, d.observed_at].every(s => typeof s === 'string' && s.length > 0)
    || !['request', 'stream', 'session'].includes(d.interaction) || !Array.isArray(d.input_modalities) || !Array.isArray(d.output_modalities)
    || !d.input_modalities.length || !d.output_modalities.length
    || ![...d.input_modalities, ...d.output_modalities].every(s => typeof s === 'string' && s.length > 0)) throw new Error('Invalid model descriptor')
  if (d.funding !== undefined && (d.funding !== 'account-quota' || d.pricing !== null
    || d.operation === 'generation' && d.interaction === 'session' && d.session?.budget !== undefined)) {
    throw new Error('Account quota funding requires distinct external accounting without a local monetary tariff or reservation')
  }
  // Current finite text operations require a context window. This is not a
  // universal field imposed on every future model operation (e.g. media IO).
  if (d.operation === 'image-generation' || d.operation === 'video-generation') {
    validateSchema(d.input)
    if (d.interaction !== 'request' || d.input.type !== 'object' || d.input.additionalProperties !== false
      || !d.output_modalities.includes(d.operation === 'image-generation' ? 'image' : 'video'))
      throw new Error('Finite media generation requires explicit input and matching output modalities')
  }
  if (d.operation === 'embedding') {
    validateEmbeddingSpec(d.embedding)
    if (d.interaction !== 'request' || d.input_modalities.length !== 1 || d.input_modalities[0] !== 'text'
      || d.output_modalities.length !== 1 || d.output_modalities[0] !== 'vector') throw new Error('Finite embeddings require text input and vector output')
  }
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
  } else if (d.interaction === 'session') {
    if (d.operation !== 'generation' || !isObject(d.session)
      || Object.keys(d.session).some(key => !['trigger', 'metering', 'max_duration_ms', 'max_responses', 'budget', 'continuation'].includes(key))
      || d.session.budget !== undefined && d.session.budget !== 'conservative'
      || d.session.continuation !== undefined && d.session.continuation !== 'provider_checkpoint'
      || (d.session.budget !== undefined || d.session.continuation !== undefined) && d.session.trigger !== 'voice_activity'
      || !['explicit', 'voice_activity'].includes(d.session.trigger) || !['response', 'turn', 'session'].includes(d.session.metering) || d.structured_output !== false
      || (d.session.trigger === 'voice_activity') !== (d.session.metering === 'session')
      || !(d.input_modalities.length === 1 && d.input_modalities[0] === 'text'
        || d.input_modalities.length === 2 && d.input_modalities[0] === 'text' && d.input_modalities[1] === 'audio')
      || d.output_modalities.length !== 1 || !['text', 'audio'].includes(d.output_modalities[0]!)
      || ![d.session.max_duration_ms, d.session.max_responses].every(n => Number.isSafeInteger(n) && n > 0)
      || d.session.max_duration_ms > (d.session.continuation ? 1860000 : 300000)
      || d.session.max_responses > (d.session.continuation ? 256 : 64)) throw new Error('Unsupported model session profile')
    if (d.output_modalities[0] === 'audio') {
      const audio = d.output_audio
      if (!isObject(audio) || Object.keys(audio).length !== (audio.delivery === 'stream' ? 6 : 5)
        || !['retained', 'stream'].includes(audio.delivery) || audio.encoding !== 'pcm_s16le'
        || audio.channels !== 1 || !Number.isSafeInteger(audio.sample_rate) || audio.sample_rate < 8000 || audio.sample_rate > 48000
        || !Number.isSafeInteger(audio.max_samples) || audio.max_samples < 1 || audio.max_samples > 2097152
        || (audio.delivery === 'stream' && (!Number.isSafeInteger(audio.max_buffer_samples)
          || audio.max_buffer_samples! < 241 || audio.max_buffer_samples! > 1048576 || d.input_audio?.delivery !== 'stream')))
        throw new Error('Session audio requires a bounded PCM format and explicit streaming buffer allowance')
    } else if (d.output_audio !== undefined) throw new Error('Text sessions cannot declare audio output')
    if (d.input_modalities.includes('audio')) {
      const audio = d.input_audio
      if (!isObject(audio) || Object.keys(audio).length !== (audio.delivery === 'stream' ? 5 : 4)
        || audio.delivery !== undefined && audio.delivery !== 'stream' || audio.encoding !== 'pcm_s16le' || audio.sample_rate !== 48000 || audio.channels !== 1
        || !Number.isSafeInteger(audio.max_samples) || audio.max_samples < 480
        || audio.max_samples > (d.session.continuation ? 86400000 : d.session.metering === 'session' ? 5760000 : 240000)
        || !['turn', 'session'].includes(d.session.metering) || d.output_audio?.sample_rate !== 24000
        || audio.delivery === 'stream' && d.output_audio.delivery !== 'stream')
        throw new Error('Audio sessions require the bounded explicit duplex turn profile')
    } else if (d.input_audio !== undefined) throw new Error('Text input cannot declare an audio attachment')
    if (d.session.trigger === 'voice_activity' && d.input_audio?.delivery !== 'stream')
      throw new Error('Voice activity requires bounded streaming audio and continuous accounting')
    validatePort(d.port)
    if (!d.port.input || !d.port.output) throw new Error('Model sessions require a duplex semantic port')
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
  validated.add(d)
  return d
}

export function validateToolChoiceModes(value: unknown, empty = false): asserts value is readonly ToolChoiceMode[] {
  if (!Array.isArray(value) || !empty && !value.length || value.some(mode => !['auto', 'none', 'allowed_tools'].includes(mode))
    || new Set(value).size !== value.length) throw new Error('Invalid tool_choice capabilities')
}
