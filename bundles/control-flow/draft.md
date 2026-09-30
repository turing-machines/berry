---
name: draft
description: Model-only flow witness draft
model:
  provider: openrouter
  id: deepseek/deepseek-v4.1-flash
  max_output_tokens: 1024
  effort: low
input:
  type: object
  properties:
    question:
      type: string
      description: Original task
    facts:
      type: array
      items:
        type: string
      description: Only permitted factual evidence
    candidate:
      type: string
      description: Current proposed answer
    attempt:
      type: integer
      minimum: 0
    max_attempts:
      type: integer
      minimum: 1
      maximum: 3
  required:
    - question
    - facts
    - candidate
    - attempt
    - max_attempts
  additionalProperties: false
output:
  type: object
  properties:
    question:
      type: string
    facts:
      type: array
      items:
        type: string
    candidate:
      type: string
    attempt:
      type: integer
    max_attempts:
      type: integer
  required:
    - question
    - facts
    - candidate
    - attempt
    - max_attempts
  additionalProperties: false
next: review
---
Replace candidate with a concise answer to question using only facts. Include all requested durations. If information is unavailable, say so; never fabricate. Increment attempt by exactly one. Preserve question, facts and max_attempts exactly. Return only the complete updated object.
