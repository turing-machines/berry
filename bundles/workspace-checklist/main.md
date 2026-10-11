---
name: workspace-checklist
description: List the task's requirements first, complete it, observe each item independently of the work's own account, and repair unmet items for up to two rounds.
language: javascript
input:
  type: string
tools: [run]
---
export default (input, tools) => tools.run(input)
