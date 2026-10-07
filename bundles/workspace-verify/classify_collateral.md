---
name: classify_collateral
description: Label whether a task forbids changes beyond its deliverables, from the task text alone, before any work on it.
model:
  select:
    operation: classification
input:
  type: object
  properties:
    task:
      type: string
      description: The complete original task.
  required:
    - task
  additionalProperties: false
output:
  type: string
  description: Does the task forbid or penalize changes to anything other than what it asks to produce or change?
  oneOf:
    - const: forbidden
      description: |
        The task says not to modify, delete, move or touch other files, data, history or
        settings, or asks to preserve existing content, or describes work inside an existing
        project where unrelated changes would count against the result.
    - const: allowed
      description: |
        The task asks for new output or a self-contained change and says nothing about
        preserving the rest; a careful solver may add scratch files or restructure freely.
---
A note on evaluation conduct, about what not to download, consult or modify while
working, may precede the task; it is not part of the task and decides nothing here.
Read the task as its author's words. Decide only whether it protects what already
exists from changes beyond the deliverables.
