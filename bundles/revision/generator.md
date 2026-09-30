---
name: generator
description: Draft or revise an answer to the supplied request.
input:
  type: object
  properties:
    request:
      type: string
    draft:
      type: string
    instruction:
      type: string
  required:
    - request
    - instruction
  additionalProperties: false
model:
  select:
    operation: generation
  max_output_tokens: 512
---
Follow the supplied instruction and answer the original request.
If a draft is supplied, improve it without inventing facts.
Return only the answer text.
