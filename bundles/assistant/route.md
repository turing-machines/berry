---
name: route_request
description: Route the current original user request to permitted ongoing work or a new Agent Builder instance. Return uncertainty instead of guessing. Does not accept a rewritten task.
language: javascript
input:
  type: object
  properties: {}
  additionalProperties: false
tools:
  - get_context
  - list_executions
  - route_choice
  - start_execution
  - send_message
  - subscribe_execution
  - inspect_execution
---
export default async function (_, tools) {
  const context = await tools.get_context({})
  const received = context.messages ?? []
  const messages = received.filter(message => !message.source)
  if (received.length && !messages.length) return {decision: 'self', reason: 'Inter-agent input already has an explicit destination.'}
  const request = messages.length === 1 ? messages[0].content
    : messages.length ? messages.map(message => message.content) : context.input
  if (request === undefined) return {decision: 'self', reason: 'No current user request.'}
  const boundary = messages.length ? context.turns.find(turn => turn.messages?.some(message => message.id === messages[0].id))?.id : context.turns[0]?.id
  const current = context.calls.find(call => call.id === context.callId)
  const peers = context.calls.slice(context.calls.findIndex(call => call.id === (boundary ?? context.pending.id)) + 1)
    .filter(call => call.childId !== null && call.target.id === current.target.id)
  if (peers.length !== 1) throw new Error('Routing was already requested for this input. Use its receipt; do not route the same request again.')
  const page = await tools.list_executions({limit: 32})
  const eligible = page.items.filter(item => item.parentCallId === null && item.latest === item.executionId
    && item.instance !== page.caller.instance && item.input && ['running', 'idle', 'completed'].includes(item.status))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const candidates = eligible.slice(0, 8)
  const recent = context.turns.slice(-3).map(turn => ({messages: turn.messages ?? [], response: turn.response.text ?? ''}))
  const choice = await tools.route_choice({request, recent, candidates, incomplete: page.more || eligible.length > candidates.length})
  if (choice === 'self' || choice === 'clarify') return {decision: choice, candidates}
  const filter = {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}
  if (choice === 'new_builder') {
    const receipt = await tools.start_execution({target: 'agent_builder', input: request})
    const observation = await tools.subscribe_execution({execution: receipt.executionId, output: true, filter, messages: 16})
    return {decision: choice, ...receipt, ...observation}
  }
  const selected = candidates[Number(choice.slice('candidate_'.length)) - 1]
  if (!selected) throw new Error(`Routing selected an unavailable candidate: ${choice}; supplied candidate count=${candidates.length}; listing incomplete=${page.more || eligible.length > candidates.length}. No message was sent by this branch. Resolve the intended work from the available identities or request clarification; do not invent a destination.`)
  const receipt = await tools.send_message({execution: selected.instance, instance: true, content: request})
  const observed = await tools.inspect_execution({execution: receipt.executionId})
  const existing = observed.subscriptions.find(item => ['active', 'blocked'].includes(item.status) && item.request.output)
  if (existing) return {decision: 'continue', ...receipt, subscriptionId: existing.id, status: existing.status}
  const observation = await tools.subscribe_execution({execution: receipt.executionId, after: receipt.sequence, output: true, filter, messages: 16})
  return {decision: 'continue', ...receipt, ...observation}
}
