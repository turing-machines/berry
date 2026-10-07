---
name: classify_precision
description: Label how precisely a task states its requirements, from the task text alone, before any work on it.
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
  description: Would two careful readers, checking the finished work against this task, check the same things the same way?
  oneOf:
    - const: precise
      description: |
        The requirements that decide acceptance name their file, value, range, format, command or
        tool, or follow from the task's own worked statement of the goal. Informal wording around
        them, a "please" or a motivation, does not make a task vague. Choose this unless the
        condition for vague is met.
    - const: vague
      description: |
        Acceptance turns on a word the task leaves open and gives no criterion for, so that one
        careful reader would check one thing and another a different thing: "repository" that may
        or may not include history, "as efficient as possible" with no target, "works correctly"
        with no stated check, "reasonable inputs" with no list. Name that word to yourself before
        choosing this.
---
A note on evaluation conduct, about what not to download, consult or modify while
working, may precede the task; it is not part of the task and decides nothing here.
Read the task as its author's words, not as a problem to solve. Decide only whether
its acceptance would be checked the same way by two careful readers.
