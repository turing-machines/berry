---
name: recording.finish
description: Report the bounded recording and transcription result from retained counters and the original source outcome. Segment text and failures are already published in source order. Completion is not an ASR quality score or proof of gap-free physical coverage.
language: javascript
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 16777216
    pending: 1
---
export default function (input, tools, context) {
  // The original recording is the only inherited asynchronous call. Its exact
  // outcome was read from its Port; consume the completion notice if present.
  void context.receive();
  const source = input.sourceOutcome;
  const observed = source && source.content;
  const complete = source?.status === 'completed' && observed?.status === 'complete'
    && observed.stop === 'confirmed' && observed.drain === 'confirmed'
    && observed.samples === input.samples && observed.segments === input.sequence
    && input.samples === input.configuration.seconds * 16000
    && input.transcribed === input.sequence
    && input.failed === 0 && input.skipped === 0 && input.gaps === 0 && input.stop === null;
  return {recording: input.recording, sourceOutcome: source, cursor: input.cursor,
    segments: input.sequence, samples: input.samples, transcribed: input.transcribed,
    failed: input.failed, skipped: input.skipped, reportedGaps: input.gaps,
    stop: input.stop, complete,
    reason: complete ? 'Requested PCM and each independent segment transcription completed. Inspect the ordered output and original evidence; acoustic coverage and recognition quality are separate.'
      : 'The full recording-to-transcription condition was not met. Retained segment observations and original outcomes identify partial work; nothing was automatically repeated.'};
}
