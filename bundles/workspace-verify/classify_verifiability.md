---
name: classify_verifiability
description: Label whether a task's requirements can all be checked from its text with files and commands, from the task text alone.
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
  description: Can every requirement that decides acceptance be checked with the task text, the finished files and a shell, given enough effort?
  oneOf:
    - const: executable
      description: |
        Each deciding requirement can be settled by reading a named file, running a named program,
        tool or command, computing a stated quantity such as a similarity, a count, a size or a
        temperature, or comparing against data the task names. Effort and run time do not make
        a requirement hidden; what matters is that the check exists and the inputs for it are
        in the task or the workspace. Choose this unless the condition for hidden is met.
    - const: hidden
      description: |
        At least one deciding requirement cannot be settled from the task and the workspace at
        all: it needs a reference answer the task does not provide, an expert judgment of
        correctness or quality the text does not reduce to a check, or an external standard the
        task only points to without stating its rules.
---
A note on evaluation conduct, about what not to download, consult or modify while
working, may precede the task; it is not part of the task and decides nothing here.
Read the task as its author's words. Decide only whether its acceptance can be
settled from the text and the workspace with files and commands.
