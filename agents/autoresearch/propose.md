---
name: propose
description: Propose one testable edit to the current best source.
outputSchema:
  type: object
  additionalProperties: false
  required: [hypothesis, oldText, newText]
  properties:
    hypothesis:
      type: string
      minLength: 1
      description: A short explanation of why this edit should improve the requested metric.
    oldText:
      type: string
      minLength: 1
      description: An exact, unique excerpt from source to replace, including its whitespace.
    newText:
      type: string
      description: The replacement text.
---
Propose one change to the supplied source. Respect its intended behavior and the user's goal.
Use the direction, current score and previous attempts to choose a new hypothesis. A failed
check is evidence about correctness. Prefer a simple change with a plausible mechanism.
Use only information that the implementation could legitimately use on a new input.
Preserve the benchmark, checks and reporting. Return an edit to source without Markdown fences.
