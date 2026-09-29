---
name: prepare_revision
description: Turn a classification result and draft into a generation request.
language: javascript
input:
  type: object
  properties:
    request: {type: string}
    draft: {type: string}
    quality:
      type: object
      properties:
        choice: {type: string, enum: [ready, revise]}
      required: [choice]
  required: [request, draft, quality]
  additionalProperties: false
output:
  type: object
  properties:
    request: {type: string}
    draft: {type: string}
    instruction: {type: string}
  required: [request, draft, instruction]
  additionalProperties: false
---
export default function (input) {
  const instruction = input.quality.choice === 'revise'
    ? 'Fix omissions and inconsistencies; fulfill the original request.'
    : 'Polish wording while preserving the facts and meaning.'
  return { request: input.request, draft: input.draft, instruction }
}
