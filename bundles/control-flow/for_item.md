---
name: for_item
description: Model-only flow witness for_item
model:
  provider: openrouter
  id: deepseek/deepseek-v4.1-flash
  max_output_tokens: 4096
  effort: low
input:
  type: object
  properties:
    items:
      type: array
      items:
        type: string
      description: Ordered items to process
    index:
      type: integer
      minimum: 0
      description: Index of the next unprocessed item
    results:
      type: array
      items:
        type: string
      description: Previously processed items
  required:
    - items
    - index
    - results
  additionalProperties: false
output:
  type: object
  properties:
    items:
      type: array
      items:
        type: string
    index:
      type: integer
    results:
      type: array
      items:
        type: string
  required:
    - items
    - index
    - results
  additionalProperties: false
next: for_condition
---
Process exactly ONE item: append the uppercase form of items[index] to results and increase index by exactly one. Preserve items and all prior results exactly. Return the updated object only. Never process more than one item.
