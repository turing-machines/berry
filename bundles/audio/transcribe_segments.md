---
name: transcribe_segments
description: Transcribe an explicitly segmented PCM16 batch of at most 15 seconds through audio.transcribe. Supply contiguous ordered segments and their source sample positions. Calls may overlap under the machine's common limits; results retain source order and every observed outcome. An observed failure or incompatible result makes complete false and text null, while successful segment transcripts remain available. Original input bytes remain in execution history. Review failed outcomes explicitly; this routine never retries, captures audio, resamples, invents timestamps or assigns speakers.
language: javascript
tools: [audio.transcribe]
input:
  type: object
  properties:
    source:
      type: object
      description: Caller-declared source identity and format; these fields are not proof of microphone identity or capture continuity.
      properties:
        id:
          type: string
        encoding:
          type: string
          const: pcm_s16le
        sampleRate:
          type: integer
          const: 16000
        channels:
          type: integer
          const: 1
        samples:
          type: integer
          minimum: 1
          maximum: 240000
      required: [id, encoding, sampleRate, channels, samples]
      additionalProperties: false
    segments:
      type: array
      description: One to eight contiguous segments covering this source; sequence starts at zero and startSample is relative to this source's sample clock. Each pcm16 is the exact canonical base64 supplied to transcription, at most 15 seconds.
      minItems: 1
      maxItems: 8
      items:
        type: object
        properties:
          sequence:
            type: integer
            minimum: 0
          startSample:
            type: integer
            minimum: 0
          samples:
            type: integer
            minimum: 1
            maximum: 240000
          pcm16:
            type: string
        required: [sequence, startSample, samples, pcm16]
        additionalProperties: false
  required: [source, segments]
  additionalProperties: false
---
export default async function (input, tools) {
  if (!input.source.id.trim()) throw new Error('A source identity is required');
  let end = 0;
  for (let index = 0; index < input.segments.length; index++) {
    const segment = input.segments[index];
    if (segment.sequence !== index || segment.startSample !== end) {
      throw new Error('Segments must be ordered and contiguous from sample zero; no transcription was requested');
    }
    // The model's pure preparation owns canonical base64 validation. Here the
    // composition checks its own sample-count claim against the encoded extent.
    const padding = segment.pcm16.endsWith('==') ? 2 : segment.pcm16.endsWith('=') ? 1 : 0;
    if (segment.pcm16.length % 4 || segment.pcm16.length / 4 * 3 - padding !== segment.samples * 2) {
      throw new Error('The encoded PCM16 extent does not match the declared segment sample count; no transcription was requested');
    }
    end += segment.samples;
  }
  if (end !== input.source.samples) throw new Error('Segments must cover the declared source sample count; no transcription was requested');
  const segments = await Promise.all(input.segments.map(async segment => {
    const position = {sequence: segment.sequence, startSample: segment.startSample, samples: segment.samples};
    try {
      const result = await tools['audio.transcribe']({pcm16: segment.pcm16});
      if (!result || typeof result !== 'object' || Array.isArray(result) || result.samples !== segment.samples || typeof result.text !== 'string') {
        return {...position, outcome: {status: 'failed', content: {error: {type: 'invalid_result',
          message: 'The operation completed, but its result lacks transcript text or does not match the declared sample count. Inspect the original result before using it.',
          expectedSamples: segment.samples}, result}}};
      }
      return {...position, outcome: {status: 'completed', content: result}};
    } catch (error) {
      if (!error.outcome) throw error;
      return {...position, outcome: error.outcome};
    }
  }));
  const complete = segments.every(segment => segment.outcome.status === 'completed');
  return {source: input.source, segments, complete,
    text: complete ? segments.map(segment => segment.outcome.content.text).join('\n') : null};
}
