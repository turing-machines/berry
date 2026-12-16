/**
 * Transcribe an explicitly segmented PCM16 batch of at most 15 seconds through audio.transcribe. Supply contiguous ordered segments and their source sample positions. Calls may overlap under the runtime's common limits; results retain source order and every observed outcome. An observed failure or incompatible result makes complete false and text null, while successful segment transcripts remain available. Original input bytes remain in execution history. Review failed outcomes explicitly; this routine never retries, captures audio, resamples, invents timestamps or assigns speakers.
 * @param {{source: {id: string, encoding: "pcm_s16le", sampleRate: 16000, channels: 1, samples: number}, segments: {sequence: number, startSample: number, samples: number, pcm16: string}[]}} input
 */
export async function transcribe_segments(input, ctx) {
  if (!Number.isInteger(input.source.sampleRate) || !Number.isInteger(input.source.channels) || !Number.isInteger(input.source.samples) || input.source.samples < 1 || input.source.samples > 240000) throw new RangeError("Invalid input")
  if (input.segments.length < 1 || input.segments.length > 8 || input.segments.some(item => !Number.isInteger(item.sequence) || item.sequence < 0 || !Number.isInteger(item.startSample) || item.startSample < 0 || !Number.isInteger(item.samples) || item.samples < 1 || item.samples > 240000)) throw new RangeError("Invalid segments")
  if (!input.source.id.trim()) throw new Error('A source identity is required')
  let end = 0
  for (const [index, segment] of input.segments.entries()) {
    if (segment.sequence !== index || segment.startSample !== end)
      throw new Error('Segments must be ordered and contiguous from sample zero')
    const bytes = Uint8Array.fromBase64(segment.pcm16)
    if (bytes.length !== segment.samples * 2 || bytes.toBase64() !== segment.pcm16)
      throw new Error('Expected canonical base64 of the declared PCM16 samples')
    end += segment.samples
  }
  if (end !== input.source.samples) throw new Error('Segments must cover the declared source sample count')
  const segments = await Promise.all(input.segments.map(async ({sequence, startSample, samples, pcm16}) => {
    const child = await ctx.call('audio.transcribe', {pcm16})
    const outcome = await child.wait()
    // Preserve the supplier's observed outcome even if its completed result
    // cannot describe this particular interval.
    const usable = outcome.status === 'completed' && outcome.value?.samples === samples && typeof outcome.value.text === 'string'
    return {call: child.id, sequence, startSample, samples, outcome, usable}
  }))
  const complete = segments.every(segment => segment.usable)
  return {source: input.source, segments, complete,
    text: complete ? segments.map(segment => segment.outcome.value.text).join('\n') : null}
}
