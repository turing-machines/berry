---
name: capture_transcribe
description: Capture one bounded segment through microphone.capture, then transcribe it through the shared finite audio library. Supply an exact discovered Device reference and a sample bound at 16000 Hz. Only a completed capture without reported discontinuities proceeds to ASR. Refused, partial, uncertain or discontinuous capture remains visible in the original outcome and is never repeated. Completion proves the named operations, not physical coverage or recognition accuracy. Configure microphone as the capture supplier and audio as the finite transcription supplier; both operations require separate grants.
language: javascript
tools:
  - microphone.capture
  - transcribe_segments
input:
  type: object
  properties:
    device:
      type: object
      description: Exact device.reference returned by the configured microphone supplier's discovery operation; no name-based selection or default substitution.
      properties:
        component:
          type: string
        id:
          type: string
        identity:
          type: string
        instance:
          type: string
      required:
        - component
        - id
        - identity
        - instance
      additionalProperties: false
    samples:
      type: integer
      minimum: 1
      maximum: 240000
  required:
    - device
    - samples
  additionalProperties: false
---
export default async function (input, tools) {
  let capture;
  try {
    capture = {status: 'completed', content: await tools['microphone.capture'](input)};
  } catch (error) {
    if (!error.outcome) throw error;
    capture = error.outcome;
  }
  const value = capture.content;
  const segment = value && typeof value === 'object' ? value.segment : null;
  if (capture.status !== 'completed' || !value || value.status !== 'complete' || !segment) {
    return {capture, transcription: null, complete: false,
      reason: 'Capture did not complete. Inspect its original outcome and retained prefix; no transcription or repeat capture was requested.'};
  }
  if (!segment.format || segment.format.encoding !== 'pcm_s16le' || segment.format.sampleRate !== 16000 || segment.format.channels !== 1
      || segment.samples !== input.samples || value.stop !== 'confirmed' || value.drain !== 'confirmed'
      || !Array.isArray(segment.packets) || !segment.packets.length) {
    return {capture, transcription: null, complete: false,
      reason: 'The observed capture does not satisfy this composition\'s finite PCM contract; the original result is retained.'};
  }
  if (segment.packets.some(packet => packet.discontinuity !== false)) {
    return {capture, transcription: null, complete: false,
      reason: 'Capture reports a discontinuity or lacks its observation. Original bytes remain retained; this composition does not join audio across a reported gap.'};
  }
  let transcription;
  try {
    transcription = {status: 'completed', content: await tools.transcribe_segments({
      source: {id: segment.use, ...segment.format, samples: segment.samples},
      segments: [{sequence: 0, startSample: 0, samples: segment.samples, pcm16: segment.pcm16}],
    })};
  } catch (error) {
    if (!error.outcome) throw error;
    transcription = error.outcome;
  }
  const complete = transcription.status === 'completed' && transcription.content.complete === true;
  return {capture, transcription, complete,
    reason: complete ? 'Finite capture and transcription completed. No reported capture gap was joined; physical coverage and recognition accuracy require separate evidence.'
      : 'Capture is retained, but transcription did not complete. Inspect the original outcome; neither operation was repeated.'};
}
