---
name: developer_request
description: Carry out the current development request using the original message and recorded prior result. Takes no generated specification.
language: javascript
input: {type: object, properties: {}, additionalProperties: false}
output: {type: object}
tools: [get_context, developer_work]
---
export function step({state, results}) {
  const consume = results.map(result => result.id)
  if (state === null) return {state: 'context', consume, calls: [{target: 'get_context', args: {}}]}
  const outcome = results[0].outcome
  const finish = result => ({state, consume, calls: [], result})
  if (outcome.status !== 'completed' || state === 'work') return finish(outcome)
  const {input, turns, pending, calls, callId, messages: current} = outcome.content
  const values = current.map(message => message.content)
  const goal = values.length && values.every(value => typeof value === 'string') ? values.join('\n\n') : values.length ? values : input
  if (typeof goal !== 'string') return finish({status: 'failed', content: 'Development requires one text request; its original content cannot be replaced with a generated specification.'})
  const start = current.length ? turns.findIndex(turn => turn.messages?.some(message => message.id === current[0].id)) : 0
  const boundary = turns[start]?.id ?? pending.id
  const self = calls.find(call => call.id === callId)
  const admitted = calls.slice(calls.findIndex(call => call.id === boundary) + 1)
    .filter(call => call.childId !== null && call.target.id === self.target.id)
  if (admitted.length !== 1) {
    return finish({status: 'failed', content: 'Development was already requested for this input. Report its outcome and wait for the next user message.'})
  }
  // The developer exposes one work interface. Read its last report as data,
  // including reports retained from earlier versions of that conversation.
  const prior = turns.flatMap(turn => turn.results).findLast(result =>
    result.outcome.status === 'completed' && result.outcome.content?.report)
  const context = turns.flatMap(turn => [
    ...(turn.messages ?? []).filter(message => !current.some(item => item.id === message.id))
      .map(message => ({role: 'user', content: message.content})),
    ...(turn.response.text ? [{role: 'assistant', content: turn.response.text}] : []),
  ])
  return {state: 'work', consume, calls: [{target: 'developer_work', args: {goal, context, previous: prior?.outcome.content.report ?? {}}}]}
}
