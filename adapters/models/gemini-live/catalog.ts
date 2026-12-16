import {isObject} from '../../../utils/object.ts'
import type {LiveLimits} from './conversation.ts'

export const liveCatalog = new URL('./models.yaml', import.meta.url)

// These limits describe the native duplex operation offered by the worker.
// Invocations can request a shorter capture or reply within this profile.
export function conversationProfile(row: Record<string, unknown> | undefined): {model: string; limits: LiveLimits} {
  if (!row || typeof row.id !== 'string' || !row.id || !isObject(row.session) || !isObject(row.input_audio) || !isObject(row.output_audio))
    throw new Error('Invalid Gemini conversation profile')
  const {session, input_audio: input, output_audio: output} = row
  const bounded = (value: unknown, maximum: number): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= maximum
  if (session.continuation !== 'provider_checkpoint' || !bounded(session.max_duration_ms, 1860000) || !bounded(session.max_responses, 256)
    || !bounded(row.max_output_tokens, 2048) || !bounded(input.max_samples, 86400000) || input.max_samples % 480 !== 0
    || input.max_samples / 48 > session.max_duration_ms || input.sample_rate !== 48000 || output.sample_rate !== 24000
    || input.channels !== 1 || output.channels !== 1 || input.encoding !== 'pcm_s16le' || output.encoding !== 'pcm_s16le'
    || !bounded(output.max_samples, 1048576) || output.max_samples !== output.max_buffer_samples)
    throw new Error('Unsupported Gemini conversation limits')
  return {model: row.id, limits: {milliseconds: input.max_samples / 48, turns: session.max_responses,
    outputSamples: output.max_samples, tokens: row.max_output_tokens, continuation: session.continuation}}
}
