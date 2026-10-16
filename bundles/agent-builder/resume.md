---
name: resume
description: Continue development that ended at a checkpoint in this conversation. The position named by the checkpoint runs again with its exact retained input under a fresh allowance; no model copies anything.
language: javascript
input:
  type: object
  properties:
    call:
      type: string
      description: The callId from the call.completed notification whose outcome was the checkpoint - a develop or resume call of this conversation.
  required:
    - call
  additionalProperties: false
output:
  type: object
  properties:
    status:
      type: string
      enum:
        - completed
        - checkpoint
        - failed
      description: completed carries the delivery in result - an installation receipt or a report. checkpoint carries the next checkpoint; call resume again with this call's ID to continue. failed carries the outcome that ended development.
    result: {}
    checkpoint:
      type: object
    outcome:
      type: object
  required:
    - status
  additionalProperties: false
port:
  input: false
  output: true
  limits:
    messages: 8192
    bytes: 16777216
    pending: 16
tools:
  - machine.context.read
  - develop:
      output: true
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 14400000
  - check_round:
      output: true
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 14400000
  - verify:
      output: true
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 14400000
  - evaluate:
      output: true
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 14400000
  - conclude:
      output: true
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 14400000
---
import {callOutcome, checkpoint, continueAt} from './continuation.mjs'

export default async function (input, tools) {
  const outcome = await callOutcome(tools, input.call)
  const point = checkpoint(outcome)
  if (!point) throw new Error(`Call ${input.call} did not end at a checkpoint; its outcome is ${JSON.stringify(outcome).slice(0, 512)}`)
  return continueAt(tools, point)
}
