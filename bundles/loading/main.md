---
name: report_assistant
description: Calculate a report using the referenced routine's instructions and interfaces.
model:
  select:
    operation: generation
  max_output_tokens: 512
tools:
  - load
output:
  type: object
  properties:
    items:
      type: integer
    total:
      type: number
  required:
    - items
    - total
  additionalProperties: false
---
Load the following routine by its listed address. Follow its instructions using
the callable names supplied in the loaded content's tools list. Return the
calculated report as the declared object. Do not invent values.

[[guide]]
