---
name: continue_development
title: Continue development
description: One scheduled occurrence of unattended development - continue the work record's checkpoint at its exact position under this occurrence's allowance, and record what happened. Deterministic; at most one position call per occurrence.
language: javascript
input:
  type: object
  properties:
    key:
      type: string
      description: The shared State key of the work record, development:<name>, written by handoff.
  required:
    - key
  additionalProperties: false
output:
  type: object
  properties:
    status:
      type: string
      enum:
        - continued
        - delivered
        - ended
        - idle
      description: continued when this occurrence reached another checkpoint, recorded for the next one; delivered when the chain completed with a receipt or a report, recorded in the work record; ended when it stopped with another outcome, recorded for the user; idle when the record is absent or no longer at a checkpoint.
    detail:
      type: string
  required:
    - status
    - detail
  additionalProperties: false
tools:
  - machine.state.read
  - machine.state.write
  - develop:
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 13800000
  - check_round:
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 13800000
  - verify:
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 13800000
  - evaluate:
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 13800000
  - conclude:
      limits:
        calls: 512
        steps: 1536
        concurrency: 2
        timeout: 13800000
---
import {checkpoint, continueAt} from './continuation.mjs'

export default async function (input, tools) {
  const current = await tools["machine.state.read"]({key: input.key})
  const record = current.value
  if (!record || typeof record !== 'object' || record.status !== 'checkpoint') {
    return {status: 'idle', detail: record ? `The work record is ${record.status}; nothing to continue.` : `No work record at ${input.key}.`}
  }
  const point = checkpoint({status: 'completed', content: {status: 'checkpoint', checkpoint: record.checkpoint}}, true)
  if (!point) return {status: 'idle', detail: 'The work record holds no checkpoint with a position and input.'}
  const ended = await continueAt(tools, point)
  const entry = {event: ended.status, position: point.position}
  const next = ended.status === 'checkpoint' ? {...record, checkpoint: ended.checkpoint}
    : ended.status === 'completed' ? {...record, status: 'delivered', result: ended.result}
    : {...record, status: 'ended', outcome: ended.outcome}
  // The record is written once per occurrence under the version read at its
  // start; a conflicting writer, such as a user stopping the work, wins.
  await tools["machine.state.write"]({key: input.key, version: current.version, value: {...next, history: [...(Array.isArray(record.history) ? record.history : []), entry]}})
  if (ended.status === 'checkpoint') return {status: 'continued', detail: `Reached the next checkpoint at ${ended.checkpoint.position}.`}
  if (ended.status === 'completed') return {status: 'delivered', detail: 'The chain completed; the result is in the work record.'}
  return {status: 'ended', detail: `Development ended at ${point.position}: ${JSON.stringify(ended.outcome).slice(0, 300)}`}
}
