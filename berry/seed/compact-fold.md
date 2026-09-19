---
name: compact-fold
description: Classify an older tool result, whether it still needs to stand in the window. The machine supplies the candidate with the goal and the recent exchange; the answers fold the result to its head and address, or keep it whole.
parameters:
  type: object
  additionalProperties: false
  properties:
    goal:
      type: string
      description: The task of the frame whose window is folding, as its system text pins it.
    recent:
      type: array
      description: The newest messages of the window, each a role and the head of its words.
      items:
        type: object
        additionalProperties: false
        properties:
          role: {type: string}
          text: {type: string}
        required: [role, text]
    candidate:
      type: object
      description: The older result offered for folding, its call and the head of its text.
      additionalProperties: false
      properties:
        request: {type: string}
        slot: {type: integer}
        call: {type: string}
        tool: {type: string}
        argument: {type: string}
        result:
          type: object
          additionalProperties: false
          properties:
            head: {type: string}
            bytes: {type: integer}
          required: [head, bytes]
        age:
          type: integer
          description: How many generations came after the result.
      required: [request, slot, call, tool, argument, result, age]
  required: [goal, recent, candidate]
model:
  class: classifier
questions:
  call_matters:
    type: noul
    instructions: The fact that this call was made, with this argument, still matters for continuing the goal; a later step may depend on knowing it happened.
    criteria:
      true: The call is part of the work's standing state, a decision, a write, a check, or evidence the goal depends on.
      false: The call was an intermediate look whose outcome the later messages already carry or supersede.
  result_verbatim:
    type: noul
    instructions: The full text of this call's result still needs to stand in the window for the work to continue; its first lines and its address, which can be read back whole at any time, would not do.
    criteria:
      true: Exact values, paths, errors or content of the result are still being used, or will be used within the next steps.
      false: The result served its step, is summarized by later messages, or can be read back by address if a detail is needed.
---
An older result of the window is offered for folding. A folded result stays in the record whole and can be read back by
its address at any time; only its place in the window changes, to its first lines and its address. Judge from the goal,
the recent exchange and the candidate alone.
