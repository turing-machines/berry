---
name: route_request
description: Delegate a self-contained message to an available agent or continue its existing work. Compose message from the conversation's goal, constraints, decisions and current request; resolve short confirmations before calling. Original current attachments are included unchanged. The classifier selects the recipient; acceptance includes delivery and observation. Call once per user input, never to poll. Only supply execution when the user explicitly requests literal delivery to that exact execution ID.
language: javascript
input:
  type: object
  properties:
    message:
      type: string
      description: A self-contained task or follow-up for the recipient. Include the relevant goal, constraints, prior decisions and requested result from this conversation. Resolve short confirmations and references; do not merely copy the latest fragment. Preserve exact identifiers, quotations, uncertainty and the user's scope. Do not invent requirements or claim unperformed work.
    execution:
      type: string
      description: Only an exact execution ID explicitly supplied by the user. Omit for ordinary routing, including references to earlier work by name or purpose.
  required: [message]
  additionalProperties: false
tools:
  - get_context
  - get_machine
  - list_executions
  - route_choice
  - start_execution:
      presentation:
        when: completed
        value:
          format: {$literal: json-render}
          title: $.output.title
          fallback: {$literal: Open the agent workspace to follow this request.}
          document:
            catalogId: $.catalogs[0].id
            catalogVersion: $.catalogs[0].version
            spec:
              root: {$literal: work}
              state: {$literal: {}}
              elements:
                work:
                  type: {$literal: ReferenceChip}
                  props:
                    title: $.output.title
                    detail: $.output.request.preview
                    reference:
                      kind: {$literal: instance}
                      id: $.output.executionId
  - send_message
  - subscribe_execution
  - inspect_execution
  - show_ui
port:
  input: false
  output: true
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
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
  const explicit = Object.hasOwn(input, 'execution') ? input : undefined
  const validRequest = args => typeof args.message === 'string' && args.message.trim().length > 0
    && (!Object.hasOwn(args, 'execution')
      || typeof request === 'string' && args.execution && request.includes(args.execution) && request.includes(args.message))
  if (!validRequest(input))
    throw new Error('Delegation requires a nonempty self-contained message. An explicit execution additionally requires its exact ID and literal message in the current user request.')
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
  const [page,children,snapshot] = await Promise.all([tools.list_executions({limit: 32}),tools.list_executions({limit:32,roots:false}),
    tools.get_machine({select: ['$.machine.agents']})])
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
  const own = items => items.filter(item => item.instance===page.caller.instance && item.parentExecutionId === item.rootExecutionId
    && item.parentCallId !== null && item.target !== current.target.id)
  const childWork=own(children.items)
  let childPage=children
  for(let pages=1;childPage.more && childWork.length<8 && pages<8;pages++){
    childPage=await tools.list_executions({limit:32,roots:false,after:childPage.cursor})
    childWork.push(...own(childPage.items))
  }
  const eligible = [...page.items.filter(item=>item.parentCallId===null && item.instance!==page.caller.instance && item.acceptsInput),...childWork]
    .filter(item=>item.latest===item.executionId && ['running','idle','completed'].includes(item.status))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const candidates = explicit ? [await tools.inspect_execution({execution: explicit.execution, instance: true})] : eligible.slice(0, 8)
  const recent = context.turns.slice(-3).map(turn => ({messages: turn.messages ?? [], response: turn.response.text ?? ''}))
  // Classification needs semantic evidence, not transport IDs or Content
  // pointers. Slot resolution below still uses the original owner observations.
  const choice = await tools.route_choice({request: input.message, original: requestEvidence, recent,
    candidates: candidates.map(item => ({description: item.description, status: item.status,
      agent: item.agent ? {name: item.agent.name, title: item.agent.title} : null,
      request: item.request ? {preview: item.request.preview, truncated: item.request.truncated} : null,
      recent: item.recent.map(message => ({direction: message.direction, preview: message.preview, truncated: message.truncated}))})),
    agents: agents.map(agent => ({name: agent.name, title: agent.title ?? agent.name, description: agent.description})),
    incomplete: page.more || childPage.more || eligible.length > candidates.length || !declared.complete || available.length + configured.length > agents.length})
  if (choice.operation === 'self' || choice.operation === 'clarify') return {decision: choice.operation, candidates}
  if (choice.operation === 'start' && choice.agent === 'none' || choice.operation === 'continue' && choice.work === 'none')
    return {decision: 'clarify', candidates, reason: 'The classifier found no unique available recipient for the requested operation.'}
  // The model authors the handoff, never binary data. Reuse original Content
  // parts so files retain their exact identity and ordinary recipient scope.
  const originals = Array.isArray(request) ? request : [request]
  const parts = originals.flatMap(value => value && typeof value === 'object' && Array.isArray(value.parts) ? value.parts : [])
  const content = parts.some(part => !Object.hasOwn(part, 'text'))
    ? {parts: [{text: input.message}, ...parts]} : input.message
  const filter = {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}
  if (choice.operation === 'start') {
    if (explicit) throw new Error('An explicit delivery cannot start a different agent. No message was sent.')
    const selected = agents[Number(choice.agent.slice('agent_'.length)) - 1]
    if (!selected) throw new Error('Routing selected an unavailable agent; no work was started.')
    const receipt = await tools.start_execution({target: selected.destination, input: content})
    const observation = await tools.subscribe_execution({execution: receipt.executionId, output: true, settled: true,
      ...(selected.conversation ? {filter} : {}), messages: 16})
    return {decision: 'start', agent: selected.id, reference: {kind: 'instance', id: receipt.executionId}, ...receipt, ...observation}
  }
  const selected = candidates[Number(choice.work.slice('candidate_'.length)) - 1]
  if (!selected) throw new Error(`Routing selected an unavailable candidate: ${choice.work}; supplied candidate count=${candidates.length}; listing incomplete=${page.more || eligible.length > candidates.length}. No message was sent by this branch. Resolve the intended work from the available identities or request clarification; do not invent a destination.`)
  if(selected.parentCallId!==null && !selected.acceptsInput)return {decision:'self',work:selected,
    reason:'The classifier selected this existing child work. It has no input port; its coordinator must use the retained outcome for a continuation, or wait while the original work is pending. No duplicate work was started.'}
  const recipient=selected.parentCallId===null?selected.instance:selected.executionId
  const reference={kind:selected.parentCallId===null?'instance':'execution',id:recipient}
  const receipt = await tools.send_message({execution: recipient, instance: selected.parentCallId===null, content})
  const observed = await tools.inspect_execution({execution: receipt.executionId})
  const existing = observed.subscriptions.find(item => ['active', 'blocked'].includes(item.status) && item.request.output && item.request.settled)
  if (existing) return {decision: 'continue', reference, ...receipt, subscriptionId: existing.id, status: existing.status}
  const observation = await tools.subscribe_execution({execution: receipt.executionId, after: receipt.sequence, output: true, settled: true,
    ...(selected.conversation ? {filter} : {}), messages: 16})
  return {decision: 'continue', reference, ...receipt, ...observation}
}
