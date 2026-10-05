import {TranscriptionResource} from '../../machine/models/resource.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import type {TranscriptionInput} from '../../machine/models/transcription.ts'
import type {Tool} from '../../machine/control/tool.ts'
import type {ToolDefinition} from '../../machine/control/tool-definition.ts'
import {validateInput, validateValue} from '../../machine/control/tool-definition.ts'
import {isObject} from '../../utils/object.ts'
import {validateBase64} from '../../utils/base64.ts'
import {ModelServerClient, ModelServerRefusal} from './client.ts'
import {ModelConstraintError} from '../../machine/models/constraints.ts'

export function audioSamples(pcm16: string): number {
  if (typeof pcm16 !== 'string' || pcm16.length > 640000) throw new ModelServerRefusal('Supply at most 15 seconds of canonical base64 PCM16')
  try {validateBase64(pcm16)} catch {throw new ModelServerRefusal('Audio must be canonical base64 PCM16: signed little-endian, mono, 16000 Hz')}
  const bytes = Buffer.byteLength(pcm16, 'base64')
  if (!bytes || bytes % 2 || bytes > 480000) throw new ModelServerRefusal('Supply one nonempty mono PCM16 segment of at most 15 seconds at 16000 Hz; segment longer recordings in the composition')
  return bytes / 2
}

// The resource owns this model connection and finite Tool implementation.
// ModelCatalog alone supplies its admitted, authorized and metered binding.
export class ModelServerTranscription extends TranscriptionResource {
  readonly definition: ToolDefinition
  readonly #client: ModelServerClient
  readonly #model: Readonly<{model: string; revision: string; operation: 'transcription'}>
  constructor(component: string, id: string, client: ModelServerClient, model: string, revision: string,
    access?: Readonly<{scope: string; ready(): Promise<void>}>) {
    const connection = component + '.' + id
    super({connection, provider: component, id: model, version: revision, operation: 'transcription', interaction: 'request',
      input_modalities: ['audio'], output_modalities: ['text'], audio: {encoding: 'pcm_s16le', sample_rate: 16000, channels: 1, max_samples: 240000},
      settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {}, pricing: null,
      source: 'Configured model-server capability', observed_at: 'configuration'},
    {identity: address({implementation: 'model-server-transcription-v2', component, id, connection: client.version, model, revision,
      scope: access?.scope ?? null}), authorize: async () => {await access?.ready(); await client.authorize()}})
    if (!component.trim() || !id.trim()) throw new Error('Transcription requires a supplying component and local ID')
    this.#client = client
    this.#model = Object.freeze({model, revision, operation: 'transcription'})
    this.definition = immutable({name: connection,
      description: 'Transcribe one finite audio segment with the selected exact local or remote model. Supply canonical base64 mono signed little-endian PCM16 at 16000 Hz, at most 15 seconds. Preserve the original audio; segment longer recordings in the composition. A refusal precedes inference; a missing response can leave computation uncertain and is never automatically replayed.',
      input: {type: 'object', properties: {pcm16: {type: 'string', description: 'Canonical base64 of the original PCM16 segment; 1..240000 samples.'}}, required: ['pcm16'], additionalProperties: false},
      output: {type: 'object', properties: {model: {type: 'string'}, revision: {type: 'string'}, samples: {type: 'integer'}, text: {type: 'string'},
        usage: {type: 'object', properties: {audioSeconds: {type: 'number'}}, required: ['audioSeconds']}},
      required: ['model', 'revision', 'samples', 'text', 'usage'], additionalProperties: false}})
  }
  close(): void {this.#client.close()}
  prepare(input: TranscriptionInput, settings: Readonly<Record<string, Json>>): Json {
    validateValue(settings, this.descriptor.settings)
    validateInput(this.definition, input)
    try {audioSamples(input.pcm16)} catch (error) {
      if (!(error instanceof ModelServerRefusal)) throw error
      throw new ModelConstraintError({error: {type: 'invalid_audio', message: error.message}})
    }
    return immutable(input)
  }
  async execute(input: unknown, call: Parameters<Tool['execute']>[1]) {
    try {
      const {pcm16} = this.prepare(input as TranscriptionInput, this.descriptor.defaults) as TranscriptionInput
      call.signal.throwIfAborted()
      const samples = audioSamples(pcm16)
      const {output, usage} = await this.#client.infer(this.#model, {pcm16}, call.signal)
      if (!isObject(output) || output.samples !== samples || typeof output.text !== 'string' || Buffer.byteLength(output.text) > 65536
        || !isObject(usage) || usage.audioSeconds !== samples / this.descriptor.audio.sample_rate)
        throw new Error('Inference transcript did not match the submitted segment; no request was replayed')
      return {isError: false, content: {model: this.#model.model, revision: this.#model.revision, samples, text: output.text, usage}}
    } catch (error) {
      if (!(error instanceof ModelServerRefusal)) throw error
      return {isError: true, content: {error: error.message}}
    }
  }
}
