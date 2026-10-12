---
name: schedule_reminder
description: Schedule one literal reminder without model generation. at is Unix milliseconds; lateBy is the maximum allowed delay in milliseconds (1 second to 24 hours). The machine must run within that window. The exact title and text appear in Notifications; the receipt proves scheduling, not delivery or that the person saw it. Cancel future delivery with machine.schedule.pause using the returned id.
language: javascript
input:
  type: object
  properties:
    title: {type: string}
    text: {type: string}
    at: {type: integer, minimum: 0}
    lateBy: {type: integer, minimum: 1000, maximum: 86400000}
  required: [title, text, at, lateBy]
  additionalProperties: false
output: {type: object}
tools: [machine.instance.read, machine.schedule.create]
---
export default async function (input, tools) {
  if (!input.title.trim() || input.title.length > 128 || !input.text.trim() || input.text.length > 8192)
    throw new Error('A reminder requires a title of 1..128 characters and text of 1..8192 characters.')
  const context = await tools["machine.instance.read"]({})
  if (typeof context.preparation !== 'string') throw new Error('Scheduling requires this assistant to run from its exact prepared installation.')
  return tools["machine.schedule.create"]({name: input.title, root: context.preparation, entry: 'remind', input: {title: input.title, text: input.text},
    start: input.at, interval: input.lateBy, until: input.at + input.lateBy, maxRuns: 1, missed: 'latest',
    limits: {calls: 3, steps: 16, concurrency: 1, timeout: input.lateBy}})
}
