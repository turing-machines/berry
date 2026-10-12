---
name: list_requirements
description: List the explicit requirements of a workspace task as separate checkable items before any work on it starts.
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
  required:
    - task
  additionalProperties: false
output:
  type: object
  properties:
    items:
      type: array
      description: Every explicit requirement of the task, one checkable fact per item, in the order the task states them.
      items:
        type: object
        properties:
          id:
            type: string
            description: R1, R2 and so on.
          requirement:
            type: string
            description: The requirement in one sentence, with the task's own paths, names, values and limits.
          check:
            type: string
            description: How a person with only the finished workspace and a shell would observe whether it holds, with every measured quantity defined the way the task defines it and located by that definition, never by an assumed shape of the solution.
        required:
          - id
          - requirement
          - check
        additionalProperties: false
  required:
    - items
  additionalProperties: false
tools:
  - computer.list_directory
  - computer.read_text
---
Nobody has worked on the task below yet. Do not solve it and do not change the
workspace. Read the task and, where it names files, read them to know what exists.

List every explicit requirement of the task as a separate item: each file or
path that must exist, its name and format, each command or program that must run,
each result it must give, each limit, range or rule the task states, and each
thing the task forbids. One checkable fact per item; do not merge two rules into
one item and do not add requirements the task does not state. Where the task
names a tool or a definition as the ground truth for a value, the item says so.

An item is a fact that must hold in the workspace when the work is done. Rules
about how to behave during the work, permissions, and descriptions of the inputs
as they already are belong to no item.

For each item, write how a person with only the finished workspace and a shell
would observe whether it holds: what to read, what to run, what to compare. The
check must not assume how the work will be structured. Define each measured
quantity the way the task defines it and say how to locate it in the deliverables
by that definition; where the task gives a ground truth, the check applies it to
the quantity as the task defines it.
