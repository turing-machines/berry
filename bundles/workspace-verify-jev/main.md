---
name: workspace-verify-jev
description: The same composition with the repair decision made by a classification routine.
language: javascript
input:
  type: string
tools: [run]
---
export default (input, tools) => tools.run(input)
