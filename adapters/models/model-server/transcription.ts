import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import {Model} from '../model.ts'
import {Content} from '../../../runtime/memory/content.ts'
import {segmentSamples, transcriptionContract, transcriptionKind} from '../../../runtime/models/transcription.ts'
import {isObject} from '../../../utils/object.ts'
import type {Logger} from '../../../utils/log.ts'
import {ModelServerClient, type ModelSelection} from './client.ts'
import {ModelServerRefusal} from './refusal.ts'

// The service's v1 transcription backend accepts one finite mono PCM16 segment.
const audio = {sample_rate: 16000, max_samples: 240000} as const

export class ModelServerTranscription implements Executor {
  readonly #client: ModelServerClient
  readonly #selection: ModelSelection
  readonly #body: Content
  readonly #log: Logger | undefined

  constructor(client: ModelServerClient, model: string, revision: string, log?: Logger) {
    this.#client = client
    this.#selection = Object.freeze({model, revision, operation: 'transcription'})
    this.#body = new Content({url: client.url, access: client.identity, ...this.#selection, audio}, 16384)
    this.#log = log?.scope('model-server.transcription')
  }

  model(provider: string, id: string): Model<typeof transcriptionKind> {
    return new Model(provider, this.#selection.model, transcriptionKind, {id, body: this.#body.value,
      ...transcriptionContract(this.#selection.model, 'through the selected model server', audio), executor: this})
  }

  validate(body: Content) {
    if (body.ref !== this.#body.ref) throw new Error('Selected transcription binding changed')
  }

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({rootId: ctx.sessionId, executionId: ctx.threadId, callId: ctx.id})
    const {pcm16} = ctx.input as {pcm16: string}
    let samples: number
    try {samples = segmentSamples(audio, pcm16)}
    catch {return {status: 'failed', value: {error: 'Invalid finite PCM16 segment'}}}
    ctx.signal.throwIfAborted()
    log?.emit('trace', 'transcription.request', {count: samples})
    try {
      const {output, usage} = await this.#client.infer(this.#selection, {pcm16}, ctx.signal)
      if (!isObject(output) || output.samples !== samples || typeof output.text !== 'string' || Buffer.byteLength(output.text) > 65536
        || !isObject(usage) || usage.audioSeconds !== samples / audio.sample_rate) throw new Error('Invalid inference result')
      log?.emit('trace', 'transcription.completed', {count: samples, outcome: 'completed'})
      return {status: 'completed', value: {model: this.#selection.model, revision: this.#selection.revision, samples, text: output.text, usage}}
    } catch (error) {
      ctx.signal.throwIfAborted()
      if (error instanceof ModelServerRefusal) {
        log?.emit('warn', 'transcription.refused', {outcome: 'failed'})
        return {status: 'failed', value: {error: error.message}}
      }
      log?.emit('warn', 'transcription.unresolved', {outcome: 'unknown'})
      return {status: 'unknown', value: {error: 'Model server inference has no confirmed result'}}
    }
  }
}
