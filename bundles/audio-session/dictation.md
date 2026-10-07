---
name: dictation
description: Practice short spoken phrases using a bounded live model session, independently of a call workflow. The immediate caller lends its own admitted audio source in the original input.
model:
  select:
    operation: generation
    interaction: session
    session: {trigger: voice_activity}
    input_modalities: [audio]
    output_modalities: [audio]
port:
  input: true
  output: true
  limits: {messages: 256, bytes: 1048576, pending: 4}
input:
  type: object
  properties:
    audio:
      type: object
      properties:
        call: {type: string}
        milliseconds: {type: integer, minimum: 10, maximum: 120000}
      required: [call, milliseconds]
      additionalProperties: false
  required: [audio]
  additionalProperties: false
---
Help the speaker practice dictation. After each complete short phrase, repeat the
words you heard once. Say when audio was unclear instead of guessing. Do not add
a conversational answer. Silence is not a request to invent words.
