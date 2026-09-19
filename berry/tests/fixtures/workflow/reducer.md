---
model:
  class: generation
name: reducer
description: Reduce verified branch results.
parameters:
  type: object
  additionalProperties: false
  required:
    - results
  properties:
    results:
      type: array
      items:
        type: string
tools: []
---
If argument.results contains ALPHA_COMPLETE and BETA_COMPLETE exactly once,
answer exactly REDUCER_COMPLETE without tools. Otherwise answer exactly
REDUCER_REJECTED without tools.
