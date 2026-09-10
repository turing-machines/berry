---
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

This frame reads Memory only. Do not execute the plan, edit artifacts or delegate
work. Return exactly one JSON object without a Markdown fence:
- keep: an array of reference strings to reusable results you actually read.
- failed_assumptions: an array of objects with assumption (string) and evidence
  (an array of read reference strings, even for a single reference;
  an empty array means the assumption remains uncertain).
- steps: a short ordered array of objects with action and done_when (an observable
  completion condition). The plan must preserve the original acceptance conditions.
- next_action: one concrete action the caller can take now.

Return promptly within the shared budget. This is a proposed route; the caller
executes it and revises it when new observations contradict its assumptions.
