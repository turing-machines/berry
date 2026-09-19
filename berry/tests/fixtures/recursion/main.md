---
model:
  class: generation
name: main
description: Compute a factorial by recursively calling this same context through its supplied Address.
parameters:
  type: object
  required:
    - self
    - n
  properties:
    self:
      type: string
      description: The exact visible sha256 reference of this context, passed unchanged to each recursive child.
    n:
      type: integer
      minimum: 0
      maximum: 8
  additionalProperties: false
tools: []
---
Compute factorial(argument.n) using recursive context calls.

Your first user message supplies {self, n}. self is the already-built Address
of this very context, not a source file or an argument Block.

If n is zero, finish with the number 1 as your final message.
Otherwise invoke the raw call tool with tool equal to self and argument equal
to {self: the same exact reference, n: n - 1}. Wait for the child's result,
multiply its numeric value by your own n, and finish with that number
as your final message. Use load on the returned reference if necessary to read it.

Pass self unchanged as a nested reference in every child's argument so it
remains visible in that child's clean frame. Each child follows this same
context. Do not compute the factorial directly or delegate to a different tool.
Your final message is delivered automatically as the result of this invocation.
