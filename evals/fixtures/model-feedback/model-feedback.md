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
        - route_choice
        - task_check
        - review_requirement
        - gen_ui
    value: {}
  required:
    - target
    - value
  additionalProperties: false
tools:
  - route_choice
  - task_check
  - review_probe
  - gen_ui
---
export default async function(input, tools) {
  if (input.target === 'review_requirement') return tools.review_probe({context: [], previous: {}, ...input.value})
  return tools[input.target](input.value)
}
