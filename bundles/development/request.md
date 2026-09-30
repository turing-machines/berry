---
name: developer_request
description: Carry out the current development request using the original message and recorded prior result. Takes no generated specification.
language: javascript
input:
  type: object
  properties:
    {}
  additionalProperties: false
output:
  type: object
tools:
  - get_context
  - developer_work
  - show_ui:
      output: true
port:
  input: false
  output: true
  limits:
    messages: 64
    bytes: 1048576
    pending: 1
---
export default async function (_, tools) {
  const {input, turns, pending, calls, callId, messages: current} = await tools.get_context({})
  const values = current.map(message => message.content)
  const goal = values.length && values.every(value => typeof value === 'string') ? values.join('\n\n') : values.length ? values : input
  if (typeof goal !== 'string') throw new Error('Development requires one text request; its original content cannot be replaced with a generated specification.')
  const start = current.length ? turns.findIndex(turn => turn.messages?.some(message => message.id === current[0].id)) : 0
  const boundary = turns[start]?.id ?? pending.id
  const self = calls.find(call => call.id === callId)
  const admitted = calls.slice(calls.findIndex(call => call.id === boundary) + 1)
    .filter(call => call.childId !== null && call.target.id === self.target.id)
  if (admitted.length !== 1) {
    throw new Error('Development was already requested for this input. Report its outcome and wait for the next user message.')
  }
  // The developer exposes one work interface. Read its last report as data,
  // including reports retained from earlier versions of that conversation.
  const prior = turns.flatMap(turn => [...(turn.notifications ?? []), ...turn.results]).findLast(result =>
    result.outcome.status === 'completed' && result.outcome.content?.report)
  const context = turns.flatMap(turn => [
    ...(turn.messages ?? []).filter(message => !current.some(item => item.id === message.id))
      .map(message => ({role: 'user', content: message.content})),
    ...(turn.response.text ? [{role: 'assistant', content: turn.response.text}] : []),
  ])
  const result = await tools.developer_work({goal, context, previous: prior?.outcome.content.report ?? {}})
  if (result.done && result.report.ui?.length) {
    try { for (const document of result.report.ui) await tools.show_ui(document) }
    catch (error) {
      if (error.outcome?.status !== 'failed') throw error
      return {...result, presentationError: error.outcome.content}
    }
  }
  return result
}
