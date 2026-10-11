---
name: workspace-routed
description: The checklist composition with a repair policy selected by classifying the task's precision, protection of existing content and verifiability before any work, and a repair gate that treats a disagreement between the observer's reading of an open point and the work's recorded reading as no defect.
language: javascript
input:
  type: string
tools: [run]
---
export default (input, tools) => tools.run(input)
