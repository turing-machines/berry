---
name: list_decisions
description: List the points at which the account of finished work records a choice between readings that the task's words or data leave open, without the account's claims about the work itself.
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
    report:
      type: string
      description: The account the work gave of itself when it finished.
  required:
    - task
    - report
  additionalProperties: false
output:
  type: object
  properties:
    decisions:
      type: array
      description: Every choice the account records between readings the task leaves open; empty when it records none.
      items:
        type: object
        properties:
          id:
            type: string
            description: D1, D2 and so on.
          question:
            type: string
            description: What the task's words or data left open, in one sentence.
          reading:
            type: string
            description: The reading the work followed, as the account states it.
          alternative:
            type: string
            description: The other reading the account names or that the question plainly admits.
          ground:
            type: string
            description: What the account gives as the reason for its reading, or "none stated".
        required:
          - id
          - question
          - reading
          - alternative
          - ground
        additionalProperties: false
  required:
    - decisions
  additionalProperties: false
---
The account below was written by whoever did the work. Do not take its word
for anything about the state of the workspace: whether files exist, whether
checks passed, whether the task is done is not your subject. Your subject is
narrower: the places where the account records that the task admitted more than
one reading and says which one the work followed.

A decision is such a place. The task's words may leave a term open (what counts
as "the repository", where "the protein" begins); the task's data may contain
something the task does not say how to handle (a placeholder symbol, an
undefined convention, a value a tool returns in two forms). The account names the
question, the reading it followed, and sometimes why. Record each as one
decision, in the account's own terms, with the alternative the account names or
that the question plainly admits.

Record nothing the account does not say. A claim that something was done or
verified is not a decision. A choice of method that the task leaves to the
worker and that changes no deliverable, such as which scripting language was
used, is not a decision either. When the account records no choice between
readings, return an empty list.
