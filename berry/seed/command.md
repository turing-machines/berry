---
name: command
description: Execute one host command in the machine workspace.
parameters:
  type: object
  additionalProperties: false
  required:
    - command
  properties:
    command:
      type: string
    cwd:
      type: string
    environment:
      type: object
      additionalProperties:
        type: string
tools: []
---
Execute the command supplied in the context descriptor argument and return its ordered
stdout, stderr, and exit events.
