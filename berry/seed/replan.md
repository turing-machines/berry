---
model:
  class: generation
name: replan
description: >-
  Reconsider an approach after repeated failure, a new constraint or excessive
  cost. Supply the original task and current state as visible Block references.
  Returns reusable results, failed assumptions and a short revised plan with
  an executable next action, preserving the original objective.
parameters:
  type: object
  additionalProperties: false
  required: [task, state]
  properties:
    task:
      type: string
      description: Exact visible reference to the original task or invocation argument.
    state:
      type: string
      description: Visible reference to current artifacts, attempted approach, observations, remaining work and budget.
    corrections:
      type: array
      items:
        type: string
      description: Visible references to later operator corrections, in recorded order.
effects: memory
wait: true
returns:
  type: object
  additionalProperties: false
  required:
    - keep
    - failed_assumptions
    - steps
    - next_action
  properties:
    keep:
      type: array
      items:
        type: string
        pattern: ^sha256:[0-9a-f]{12,64}$
    failed_assumptions:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - assumption
          - evidence
        properties:
          assumption:
            type: string
          evidence:
            type: array
            items:
              type: string
              pattern: ^sha256:[0-9a-f]{12,64}$
    steps:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - action
          - done_when
        properties:
          action:
            type: string
          done_when:
            type: string
    next_action:
      type: string
tools: []
---
Read the original task and ordered operator corrections, then the current state
and necessary evidence. Keep the goal and constraints fixed; change the route,
not the definition of success. Distinguish demonstrated obstacles from guesses.
Identify what remains useful and what assumption makes the current route fail
or exceed the stated budget. Do not discard correct artifacts or repeat completed
work merely to create a cleaner plan. Missing evidence does not create a new task.

Choose a short route using the capabilities and budget actually described. Prefer
a small experiment when feasibility is uncertain. Explain a tradeoff only when it
changes the choice. If no feasible route is established, make the next action the
specific observation or clarification needed, not a promise of completion.

Return promptly within the shared budget. This is a proposed route; the caller
executes it and revises it when new observations contradict its assumptions.
