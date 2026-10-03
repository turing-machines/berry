---
name: conclude
description: Report the end of development that installs nothing - a goal completed without installation, or work that stopped.
model:
  select:
    operation: generation
    interaction: stream
  max_output_tokens: 4096
  effort: low
input:
  type: object
  properties:
    goal:
      type: string
      description: The user's complete request, word for word.
    candidate:
      type: object
      description: The builder's last report of the candidate.
    observation:
      type: object
      description: The independent observation of that candidate.
    decision:
      type: string
      enum:
        - complete
        - blocked
      description: complete means the goal was accepted and asked for no installation. blocked means an explicit requirement cannot be satisfied or observed here.
  required:
    - goal
    - candidate
    - observation
    - decision
  additionalProperties: false
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 4194304
    pending: 16
output:
  type: object
  properties:
    done:
      type: boolean
      description: true only for decision complete.
    summary:
      type: string
      description: What exists and what was observed, taken from the candidate and the observation.
    problems:
      type: array
      description: For blocked, each unmet or unobservable requirement with the missing Tool, resource or fact. Empty for complete.
      items:
        type: string
  required:
    - done
    - summary
    - problems
  additionalProperties: false
---
Write the final report of a development round that installs nothing. Use only
what input.candidate and input.observation state; add no claim of your own.

For decision complete return done:true with a short account of what was built
or checked and the observer's limitations.

For decision blocked return done:false. In problems name each requirement whose
coverage row is failed or not_observed and what is missing to satisfy or observe
it. Say which work is retained: the candidate's roots and running services stay
as they are. Nothing was installed.
