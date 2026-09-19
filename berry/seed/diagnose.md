---
model:
  class: generation
name: diagnose
description: >-
  Break a repeated-failure loop in a separate frame. Supply original task,
  actual failure and attempted fixes as visible Block references. Returns
  competing causal hypotheses and a discriminating experiment for the caller
  to execute, not another speculative patch.
parameters:
  type: object
  additionalProperties: false
  required: [task, failure]
  properties:
    task:
      type: string
      description: Exact visible reference to the original task or invocation argument.
    failure:
      type: string
      description: Exact visible reference to the actual failing observation, with command and input when available.
    corrections:
      type: array
      items:
        type: string
      description: Visible references to later operator corrections, in recorded order.
    attempts:
      type: array
      items:
        type: string
      description: Visible references to previous changes and their observed results, in order.
effects: memory
wait: true
returns:
  type: object
  additionalProperties: false
  required:
    - facts
    - hypotheses
    - next_check
  properties:
    facts:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - observation
          - evidence
        properties:
          observation:
            type: string
          evidence:
            type: array
            items:
              type: string
              pattern: ^sha256:[0-9a-f]{12,64}$
    hypotheses:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - cause
          - prediction
          - check
        properties:
          cause:
            type: string
          prediction:
            type: string
          check:
            type: string
    next_check:
      type: string
tools: []
---
Read the original task and ordered operator corrections, then the failure and
relevant attempted fixes by their given references. Separate observed facts from
the caller's explanations. A failure
code, symptom or repeated assertion is not a cause. Missing output is not proof
that an action never ran. Preserve the original required behavior.

Identify a small set of plausible, distinct explanations consistent with the
evidence. For each, state a prediction and an experiment that could falsify it.
Prefer the cheapest experiment whose outcomes distinguish the leading causes;
do not recommend repeating an unchanged check that already has an answer.
Account for changed inputs, artifact versions, execution paths and environment.
If evidence identifies a cause, explain the causal link and the narrow repair
to test. Otherwise say what is unknown instead of presenting a guess as a fix.

Return promptly within the shared budget.

The caller runs the experiment and decides from its receipt. Your explanation
is a hypothesis until supported by an observation; a successful return is not
a successful repair.
