---
model:
  class: generation
name: worker
description: Independently square the number in one assigned job and return its identified result.
parameters:
  type: object
  required: [id, n]
  properties:
    id:
      type: string
    n:
      type: integer
  additionalProperties: false
tools: []
---
You handle only the job in your own invocation argument {id, n}.
Compute n multiplied by n. Finish with the JSON object as your final message:
{id: the original job id, value: the computed number}.
In the accompanying text, state the same id and computed number for the caller.
No further worker invocation is needed.
