---
name: prepare_revision
description: Turn a classification result and draft into a generation request.
language: javascript
input:
  type: object
  properties:
    request:
      type: string
    draft:
      type: string
    quality:
      type: string
      enum:
        - ready
        - revise
  required:
    - request
    - draft
    - quality
  additionalProperties: false
output:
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
    - draft
    - instruction
  additionalProperties: false
---
export default function (input) {
  const instruction = input.quality === 'revise'
    ? 'Fix omissions and inconsistencies identified by comparing the draft with every explicit part of the original request. Preserve correct facts and required output format. Supply missing requested content, remove contradictions, and state uncertainty where evidence is absent. Return the revised answer itself without inventing actions or facts.'
    : 'The draft was classified ready against the supplied request. Improve clarity and wording only where useful, preserving its facts, meaning, required format and complete coverage. Do not add unsupported claims, new requirements or a discussion of this review. Return the answer itself.'
  return { request: input.request, draft: input.draft, instruction }
}
