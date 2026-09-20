---
model:
  class: live
  role: speech
name: transcribe
session: true
description: Transcribe a captured microphone stream and process its completed transcript.
parameters:
  type: object
  additionalProperties: false
  properties:
    recording: {type: string}
on_stop:
  if: json($($($head.edges[json($head.data()).content]).edges[json($($head.edges[json($head.data()).content]).data())[0].data]).data()).transcript
  matches: {type: array, minItems: 1}
  then:
    return:
      $call: ./recording-summary.md
      args: json($($($head.edges[json($head.data()).content]).edges[json($($head.edges[json($head.data()).content]).data())[0].data]).data())
  else:
    return: ""
---
The speech model transcribes this recording until capture closes. Keep settled
utterances and gaps in the recording; its completed transcript is the output.
