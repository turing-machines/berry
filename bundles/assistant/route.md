---
name: route_request
description: Route the current original user request once to observed work or an available agent. Call route_request({}) for ordinary requests; the original request is read automatically. Only when the user explicitly supplies an execution ID and exact text, provide both execution and content copied from that request. Start/continue already includes delivery. Never repeat delivery to poll.
language: javascript
input:
  type: object
  properties:
    execution:
      type: string
      description: Only an exact execution ID explicitly supplied by the user. Omit for ordinary routing, including references to earlier work by name or purpose.
    content:
      type: string
      description: Only exact text the user explicitly asks to send to the supplied execution ID. Omit for ordinary routing; the routine reads the original request itself.
  additionalProperties: false
tools:
  - get_context
  - get_machine
  - list_executions
  - route_choice
  - start_execution
  - send_message
  - subscribe_execution
  - inspect_execution
---
export default async function (input, tools) {
  const context = await tools.get_context({recent: 3})
  const received = context.messages ?? []
  const messages = received.filter(message => !message.source)
  if (received.length && !messages.length) return {decision: 'self', reason: 'Inter-agent input already has an explicit destination.'}
  const request = messages.length === 1 ? messages[0].content
    : messages.length ? messages.map(message => message.content) : context.input
  const observedMessages = context.evidence.messages.filter(message => !message.source)
  const requestEvidence = observedMessages.length === 1 ? observedMessages[0].content
    : observedMessages.length ? observedMessages.map(message => message.content) : context.evidence.input
  if (request === undefined) return {decision: 'self', reason: 'No current user request.'}
  const explicit = Object.hasOwn(input, 'execution') || Object.hasOwn(input, 'content') ? input : undefined
  const validRequest = args => !Object.hasOwn(args, 'execution') && !Object.hasOwn(args, 'content')
    || typeof request === 'string' && args.execution && args.content && request.includes(args.execution) && request.includes(args.content)
  if (!validRequest(input))
    throw new Error('An explicit delivery requires its exact execution ID and unmodified text in the current user request. Ordinary routing uses route_request({}) with no arguments.')
  const boundary = messages.length ? context.turns.find(turn => turn.messages?.some(message => message.id === messages[0].id))?.id : context.turns[0]?.id
  const current = context.calls.find(call => call.id === context.callId)
  const peers = context.calls.slice(context.calls.findIndex(call => call.id === (boundary ?? context.pending.id)) + 1)
    .filter(call => call.childId !== null && call.target.id === current.target.id)
  const position = peers.findIndex(call => call.id === context.callId)
  if (position < 0) throw new Error('The original routing call is not present in the recorded caller context.')
  if (position > 0) {
    const held = await tools.get_context({select: ['$.parent.calls']})
    for (const earlier of peers.slice(0, position)) {
      const index = held.values['$.parent.calls'].findIndex(call => call.id === earlier.id)
      if (index < 0) throw new Error('The original routing receipt is unavailable; no message was sent.')
      const path = '$.parent.calls[' + index + ']'
      const prior = await tools.get_context({select: [path + '.input']})
      // The same routine rejects these exact arguments above, before choosing
      // or sending anything. Even a concurrent malformed call cannot claim the
      // user input. Failed/unfinished calls with valid arguments still own it.
      if (!Object.hasOwn(prior.values, path + '.input')) throw new Error('Original routing arguments are unavailable; no message was sent.')
      if (!validRequest(prior.values[path + '.input'])) continue
      const status = held.values['$.parent.calls'][index].status
      if (status !== 'completed')
        return {decision: ['accepted', 'running'].includes(status) ? 'pending' : 'failed', callId: earlier.id,
          reason: 'Use the original routing result; this request was not dispatched again.'}
      const result = await tools.get_context({select: [path + '.output']})
      return result.values[path + '.output']
    }
  }
  const page = await tools.list_executions({limit: 32})
  const snapshot = await tools.get_machine({select: ['$.machine.agents']})
  const declared = snapshot.values['$.machine.agents']
  const startable = page.targets.filter(target => target.startable && target.target !== page.caller.target)
  const available = declared.items.flatMap(agent => {
    const destination = startable.find(target => target.target === agent.target && target.agents.includes(agent.id))
    return agent.status === 'available' && destination ? [{...agent, destination: destination.id}] : []
  })
  // Explicit assembly exports predate public package declarations. Their own
  // discovered descriptions are the evidence; no reserved agent name is used.
  const configured = startable.filter(target => target.configured && !target.agents.length)
    .map(target => ({id: target.id, target: target.target, destination: target.id, name: target.name,
      description: target.description, conversation: target.conversation}))
  const agents = [...available, ...configured].slice(0, 8)
  const eligible = page.items.filter(item => item.parentCallId === null && item.latest === item.executionId
    && item.instance !== page.caller.instance && item.acceptsInput && ['running', 'idle', 'completed'].includes(item.status))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const candidates = explicit ? [await tools.inspect_execution({execution: explicit.execution, instance: true})] : eligible.slice(0, 8)
  const recent = context.turns.slice(-3).map(turn => ({messages: turn.messages ?? [], response: turn.response.text ?? ''}))
  const choice = await tools.route_choice({request: requestEvidence, recent, candidates, agents,
    incomplete: page.more || eligible.length > candidates.length || !declared.complete || available.length + configured.length > agents.length})
  if (choice === 'self' || choice === 'clarify') return {decision: choice, candidates}
  const filter = {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}
  if (choice.startsWith('agent_')) {
    if (explicit) throw new Error('An explicit delivery cannot start a different agent. No message was sent.')
    const selected = agents[Number(choice.slice('agent_'.length)) - 1]
    if (!selected) throw new Error('Routing selected an unavailable agent; no work was started.')
    const receipt = await tools.start_execution({target: selected.destination, input: request})
    const observation = await tools.subscribe_execution({execution: receipt.executionId, output: true, settled: true,
      ...(selected.conversation ? {filter} : {}), messages: 16})
    return {decision: 'start', agent: selected.id, reference: {kind: 'instance', id: receipt.executionId}, ...receipt, ...observation}
  }
  const selected = candidates[Number(choice.slice('candidate_'.length)) - 1]
  if (!selected) throw new Error(`Routing selected an unavailable candidate: ${choice}; supplied candidate count=${candidates.length}; listing incomplete=${page.more || eligible.length > candidates.length}. No message was sent by this branch. Resolve the intended work from the available identities or request clarification; do not invent a destination.`)
  const receipt = await tools.send_message({execution: selected.instance, instance: true, content: explicit ? explicit.content : request})
  const observed = await tools.inspect_execution({execution: receipt.executionId})
  const existing = observed.subscriptions.find(item => ['active', 'blocked'].includes(item.status) && item.request.output && item.request.settled)
  if (existing) return {decision: 'continue', reference: {kind: 'instance', id: selected.instance}, ...receipt, subscriptionId: existing.id, status: existing.status}
  const observation = await tools.subscribe_execution({execution: receipt.executionId, after: receipt.sequence, output: true, settled: true,
    ...(selected.conversation ? {filter} : {}), messages: 16})
  return {decision: 'continue', reference: {kind: 'instance', id: selected.instance}, ...receipt, ...observation}
}
