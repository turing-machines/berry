---
name: recording.pump
description: Process one bounded window of the already admitted recording. Keep source positions and original ASR outcomes; next passes only counters and the cursor, never accumulated PCM. This internal position does not start a microphone.
language: javascript
tools:
  - machine.call.read
  - machine.call.send
  - transcribe_segments:
      async: true
next:
  select: $.output.next
  cases:
    more: recording.pump
    done: recording.finish
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 16777216
    pending: 1
---
export {default} from './pump.mjs';
