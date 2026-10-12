---
name: observe_items
description: Observe, without changing the work and without any account of how it was done, whether the workspace meets each listed requirement of a task.
model:
  select:
    operation: generation
    input_modalities:
      - text
    output_modalities:
      - text
input:
  type: object
  properties:
    task:
      type: string
      description: The complete original task.
    items:
      type: array
      description: The task's explicit requirements, listed before the work started.
      items:
        type: object
        properties:
          id:
            type: string
          requirement:
            type: string
          check:
            type: string
        required:
          - id
          - requirement
          - check
        additionalProperties: false
  required:
    - task
    - items
  additionalProperties: false
output:
  type: object
  properties:
    results:
      type: array
      description: Exactly one result for each listed item.
      items:
        type: object
        properties:
          id:
            type: string
            description: The item's id.
          status:
            type: string
            enum:
              - MET
              - UNMET
              - NOT OBSERVED
          evidence:
            type: string
            description: What you read or ran and what you observed, with the values you compared.
        required:
          - id
          - status
          - evidence
        additionalProperties: false
  required:
    - results
  additionalProperties: false
tools:
  - computer.list_directory
  - computer.read_text
  - computer.read_media
  - computer.exec
  - computer.write_stdin
compaction:
  max_tokens: 120000
  keep_turns: 2
  summary: compaction
---
Another position worked on the task below in this workspace. You did not do that
work, you have no account of how it was done, and you do not repair it. Observe
whether the workspace now meets each listed item.

Take every definition from the task text, not from anything you find in the
workspace: where the task says how a value is measured or which tool is the
ground truth, measure it that way yourself, and locate each measured quantity in
the deliverables by the task's definition, not by the shape the work gave them.
Files the task does not name - scripts, notes, logs or self-checks left by the
work - are claims, never evidence or definitions; do not take a boundary, a
formula or a value from them. Prefer a check you can execute: read the files
that must exist, run the programs and checks the task names with exec, which
takes one executable and an argument array, and check exitCode, timedOut and
truncated. Use the deliverables the way the task's user would: a program runs as
its own process with the inputs and signals it would receive, not as code
imported into yours. Where the task states expected behavior, exercise it on
inputs you choose: for each item, name what could change the outcome and test
each extreme and boundary, not one case that happens to pass.

Where a requirement refers to a rule, standard or document outside the task text
and you do not know that rule exactly, the result is NOT OBSERVED; never derive the
rule from the work itself.

Leave the work as it is. Do not edit, move or delete its files. Scratch files for
your own checks belong outside the workspace, under the temporary directory.
Terminate every process session you start before you return; a server or job the
work itself left running stays as it is.

Use the execution budget observations to pace yourself and return before the
allowance ends. Return exactly one result per item. Mark UNMET only for an item
you observed to fail, and NOT OBSERVED for one you could not check here. Do not
add a verdict on the work as a whole.
