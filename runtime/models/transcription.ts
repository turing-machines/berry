import {validateBase64, base64Bytes} from '../../utils/base64.ts'
import {Content} from '../memory/content.ts'

export const transcriptionKind = 'audio.transcribe'
export const transcriptionRequirement = new Content({kind: transcriptionKind}, 1024)

export function transcriptionContract(model: string, route: string, audio: Readonly<{max_samples: number; sample_rate: number}>) {
  return {description: `Transcribe one finite audio segment with ${model} ${route}. Supply canonical base64 mono signed little-endian PCM16 at ${audio.sample_rate} Hz, at most ${audio.max_samples / audio.sample_rate} seconds. The audio leaves this runtime for the serving provider. Preserve the original audio and segment longer recordings in the composition. A refusal precedes inference. A missing response can leave computation uncertain.`,
    input: {type: 'object', properties: {pcm16: {type: 'string', description: `Canonical base64 of the original PCM16 segment; 1..${audio.max_samples} samples.`}},
      required: ['pcm16'], additionalProperties: false},
    output: {type: 'object', properties: {model: {type: 'string'}, revision: {type: 'string'}, samples: {type: 'integer'}, text: {type: 'string'}, usage: {type: 'object'}},
      required: ['model', 'revision', 'samples', 'text', 'usage'], additionalProperties: false}} as const
}

// Every supplier admits the same segment: the canonical base64 of one nonempty
// mono PCM16 run within its declared capacity. The refusal precedes any request.
export function segmentSamples(audio: Readonly<{max_samples: number; sample_rate: number}>, pcm16: unknown): number {
  const seconds = audio.max_samples / audio.sample_rate
  if (typeof pcm16 !== 'string' || pcm16.length > Math.ceil(audio.max_samples * 2 / 3) * 4) throw new Error(`Supply at most ${seconds} seconds of canonical base64 PCM16`)
  try {validateBase64(pcm16)} catch {throw new Error(`Audio must be canonical base64 PCM16: signed little-endian, mono, ${audio.sample_rate} Hz`)}
  const bytes = base64Bytes(pcm16)
  if (!bytes || bytes % 2 || bytes > audio.max_samples * 2)
    throw new Error(`Supply one nonempty mono PCM16 segment of at most ${seconds} seconds at ${audio.sample_rate} Hz; segment longer recordings in the composition`)
  return bytes / 2
}
