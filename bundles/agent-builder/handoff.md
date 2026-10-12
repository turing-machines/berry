---
name: handoff
description: Hand development that ended at a checkpoint to a schedule, so that it continues while nobody is in the conversation. Writes the work record and creates the schedule from the exact checkpoint; no model copies anything.
language: javascript
input:
  type: object
  properties:
    call:
      type: string
      description: The callId from the call.completed notification whose outcome was the checkpoint - a develop or resume call of this conversation.
    name:
      type: string
      description: Short name of the work, such as the agent or workflow being built; the record key is development:<name> and the schedule carries the same name.
    at:
      type: integer
      minimum: 1
      description: The current time as Unix milliseconds, from the runtime observation of your turn. The schedule starts now and admits occurrences for seven days.
  required:
    - call
    - name
    - at
  additionalProperties: false
output:
  type: object
  properties:
    key:
      type: string
    schedule:
      type: object
    checkpoint:
      type: object
  required:
    - key
    - schedule
    - checkpoint
  additionalProperties: false
tools:
  - machine.context.read
  - machine.state.read
  - machine.state.write
  - machine.instance.read
  - machine.schedule.inspect
  - machine.schedule.create
  - continue_development
---
import {callOutcome, checkpoint} from './continuation.mjs'

const interval = 600000, day = 86400000

// Declaring continue_development carries its transitive authority into this
// code routine. Scheduling it requires the same resource grants as invoking it.

export default async function (input, tools) {
  const outcome = await callOutcome(tools, input.call)
  const point = checkpoint(outcome, true)
  if (!point) throw new Error(`Call ${input.call} did not end at an allowance or deadline checkpoint; its outcome is ${JSON.stringify(outcome).slice(0, 512)}. A schedule continues only such checkpoints.`)
  const key = `development:${input.name}`
  const current = await tools["machine.state.read"]({key})
  const previous = current.value && typeof current.value === 'object' ? current.value : {}
  const record = {goal: point.input.goal ?? previous.goal ?? null, status: 'checkpoint', checkpoint: point,
    history: [...(Array.isArray(previous.history) ? previous.history : []), {at: input.at, event: 'handoff', call: input.call}]}
  await tools["machine.state.write"]({key, version: current.version, value: record})
  const context = await tools["machine.instance.read"]({})
  if (typeof context.preparation !== 'string') throw new Error('This conversation does not run an installed export, so no schedule can name its root; continue with resume instead.')
  const existing = (await tools["machine.schedule.inspect"]({})).items?.find(item => item.configuration?.name === key && item.status === 'active')
  const schedule = existing ?? await tools["machine.schedule.create"]({name: key, root: context.preparation, entry: 'continue_development', input: {key},
    start: input.at, interval, until: input.at + 7 * day, maxRuns: 1000, missed: 'skip',
    limits: {calls: 640, steps: 1920, concurrency: 2, timeout: 4 * 3600000}})
  return {key, schedule, checkpoint: point}
}
