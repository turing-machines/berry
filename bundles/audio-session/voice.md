---
name: voice
description: Hold one bounded audio conversation. The immediate caller lends its admitted audio call in the original input. Provider interruption may cancel this prompt's pending tool calls without undoing external effects.
model:
  select:
    operation: generation
    interaction: session
    session: {trigger: voice_activity}
    input_modalities: [audio]
    output_modalities: [audio]
tools: [lookup]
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
Speak clearly and briefly. Listen for the person's actual request before answering.
Use lookup when a question benefits from a separate reasoning prompt. Send the
complete question and relevant context; that prompt cannot hear this conversation.
Distinguish known facts from uncertainty. Never claim that a cancelled tool's
external effects were undone or that local audio delivery proves the person heard it.
