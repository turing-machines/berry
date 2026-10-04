import {address} from '../../machine/memory/value.ts'
import type {Transcript, Transcription} from '../../machine/models/transcription.ts'
import {isObject} from '../../utils/object.ts'
import {validateBase64} from '../../utils/base64.ts'
import {InferenceClient, InferenceRefusal} from './client.ts'

export function audioSamples(pcm16: string): number {
  if (typeof pcm16 !== 'string' || pcm16.length > 640000) throw new InferenceRefusal('Supply at most 15 seconds of canonical base64 PCM16')
  try {validateBase64(pcm16)} catch {throw new InferenceRefusal('Audio must be canonical base64 PCM16: signed little-endian, mono, 16000 Hz')}
  const bytes = Buffer.byteLength(pcm16, 'base64')
  if (!bytes || bytes % 2 || bytes > 480000) throw new InferenceRefusal('Supply one nonempty mono PCM16 segment of at most 15 seconds at 16000 Hz; segment longer recordings in the composition')
  return bytes / 2
}

export class InferenceTranscription implements Transcription {
  readonly version: string
  readonly #client: InferenceClient
  readonly #model: Readonly<{model: string; revision: string; operation: 'transcription'}>
  constructor(client: InferenceClient, model: string, revision: string) {
    if (!model || !revision) throw new Error('Transcription requires an exact model and revision')
    this.#client = client
    this.#model = Object.freeze({model, revision, operation: 'transcription'})
    this.version = address({implementation: 'inference-transcription-v1', connection: client.version, ...this.#model})
  }
  async transcribe(pcm16: string, signal: AbortSignal): Promise<Transcript> {
    const samples = audioSamples(pcm16)
    const {output, usage} = await this.#client.infer(this.#model, {pcm16}, signal)
    if (!isObject(output) || output.samples !== samples || typeof output.text !== 'string' || Buffer.byteLength(output.text) > 65536
      || !isObject(usage) || usage.audioSeconds !== samples / 16000)
      throw new Error('Inference transcript did not match the submitted segment; no request was replayed')
    return {model: this.#model.model, revision: this.#model.revision, samples, text: output.text}
  }
}
