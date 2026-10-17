---
name: feedback_probe
description: Invoke an unchanged shipped classifier with the complete supplied evaluation case.
language: javascript
input:
  type: object
  properties:
    target:
      type: string
      enum:
        - gen_ui
    value: {}
  required:
    - target
    - value
  additionalProperties: false
tools:
  - gen_ui
---
export default async function(input, tools) {
  return tools[input.target](input.value)
}
