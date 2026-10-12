---
name: record_transcribe
description: Record once through microphone.record and transcribe retained segments through the shared finite ASR library while recording continues. Supply an exact Device reference, PCM duration, bounded inference parallelism, unread-record threshold and explicit gap policy. Output contains ordered segment observations and a final bounded report, not an asserted continuous transcript. Cancellation stops attached work. A backlog or inference failure requests source stop without retrying either operation. Configure microphone and audio independently; grant machine.call.read and machine.call.send for this invocation's own call ports.
language: javascript
tools:
  - microphone.record:
      async: true
next: recording.pump
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 16777216
    pending: 1
input:
  type: object
  properties:
    device:
      type: object
      properties:
        component: {type: string}
        id: {type: string}
        identity: {type: string}
        instance: {type: string}
      required: [component, id, identity, instance]
      additionalProperties: false
    seconds:
      type: integer
      minimum: 1
      maximum: 300
      description: Requested PCM duration. The selected recording supplier may impose a smaller limit. No call is automatically reopened.
    parallelism:
      type: integer
      minimum: 1
      maximum: 2
      description: Maximum finite ASR calls in one processing window. Capture, a waiting read and inference also consume the machine's common slots.
    maxPending:
      type: integer
      minimum: 1
      maximum: 32
      description: Request source stop when a page reports more unread retained records than this threshold. This is checked between reads, not continuously. Already retained audio remains available.
    gapPolicy:
      type: string
      enum: [stop, transcribe]
      description: stop refuses inference on reported gaps and requests stop; transcribe processes available original bytes while preserving gap observations. Neither policy reconstructs missing audio or certifies coverage.
  required: [device, seconds, parallelism, maxPending, gapPolicy]
  additionalProperties: false
---
export default async function (input, tools, context) {
  const work = tools['microphone.record']({device: input.device, seconds: input.seconds});
  void work.catch(() => {});
  const recording = await context.receipt(work);
  context.emit({type: 'recording.started', recording});
  return {configuration: input, recording, cursor: 0, sequence: 0, samples: 0,
    transcribed: 0, failed: 0, skipped: 0, gaps: 0, stop: null, sourceOutcome: null, done: false};
}
