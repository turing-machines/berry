---
name: route_request
description: Delegate a self-contained message to an available agent or continue its existing work. It knows every installed agent and its purpose, so call it directly for a request that may belong to one, without searching for the answer first; it answers clarify when none fits. Compose message from the conversation's goal, constraints, decisions and current request; resolve short confirmations before calling. Original current attachments are included unchanged. The classifier selects the recipient; the result is the recipient's answer. Call once per user input, never to poll. Only supply execution when the user explicitly requests literal delivery to that exact execution ID.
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
  - machine.context.read
  - machine.catalog.read
  - machine.execution.list
  - route_choice
  - machine.execution.start
  # Every handoff to a conversation shows the same quiet reference to it.
  - machine.execution.send:
      presentation:
        when: completed
        value:
          format: {$literal: json-render}
          title: $.output.title
          fallback: {$literal: Open this conversation.}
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
                    detail: {$literal: ''}
                    reference:
                      kind: {$literal: instance}
                      id: $.input.execution
  - machine.execution.subscribe
  - machine.execution.inspect
  - machine.ui.publish
port:
  input: true
  output: true
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
---
export default async function (input, tools, port) {
  const context = await tools["machine.context.read"]({recent: 12})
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
    const held = await tools["machine.context.read"]({select: ['$.parent.calls']})
    for (const earlier of peers.slice(0, position)) {
      const index = held.values['$.parent.calls'].findIndex(call => call.id === earlier.id)
      if (index < 0) throw new Error('The original routing receipt is unavailable; no message was sent.')
      const path = '$.parent.calls[' + index + ']'
      const prior = await tools["machine.context.read"]({select: [path + '.input']})
      // The same routine rejects these exact arguments above, before choosing
      // or sending anything. Even a concurrent malformed call cannot claim the
      // user input. Failed/unfinished calls with valid arguments still own it.
      if (!Object.hasOwn(prior.values, path + '.input')) throw new Error('Original routing arguments are unavailable; no message was sent.')
      if (!validRequest(prior.values[path + '.input'])) continue
      const status = held.values['$.parent.calls'][index].status
      if (status !== 'completed')
        return {decision: ['accepted', 'running'].includes(status) ? 'pending' : 'failed', callId: earlier.id,
          reason: 'Use the original routing result; this request was not dispatched again.'}
      const result = await tools["machine.context.read"]({select: [path + '.output']})
      return result.values[path + '.output']
    }
  }
  // The classifier reads the user's recent exchanges, not the Tool steps between them.
  const recent = context.turns.filter(turn => turn.messages?.length || turn.response.text).slice(-6)
    .map(turn => ({messages: turn.messages ?? [], response: turn.response.text ?? ''}))
  const workEvidence = item => ({description: item.description, status: item.status,
    agent: item.agent ? {name: item.agent.name, title: item.agent.title} : null,
    request: item.request ? {preview: item.request.preview, truncated: item.request.truncated} : null,
    recent: item.recent.map(message => ({direction: message.direction, preview: message.preview, truncated: message.truncated}))})
  // Eight is the comparison width, never the discovery limit. The previous
  // winner competes with each following batch. No partial result admits work.
  const choose = async (kind, items, describe) => {
    let selected = null
    for (let offset = 0; offset < items.length;) {
      const batch = selected === null ? [] : [selected]
      while (batch.length < 8 && offset < items.length) batch.push(items[offset++])
      const choice = await tools.route_choice({kind, request: input.message, original: requestEvidence, recent,
        options: batch.map(describe)})
      if (choice === 'ambiguous') return {ambiguous: true}
      if (choice === 'none') {selected = null; continue}
      const index = Number(choice.slice('option_'.length)) - 1
      if (!/^option_[1-8]$/.test(choice) || !batch[index]) throw new Error('The classifier selected an unavailable option; no message was sent.')
      selected = batch[index]
    }
    return {selected}
  }
  let selected, destination
  if (explicit) {
    // The user already chose an exact instance and literal message. The same
    // permission-checked route delivers it without a second semantic decision.
    selected = await tools["machine.execution.inspect"]({execution: explicit.execution, instance: true})
    if (!selected.acceptsInput) throw new Error('The explicitly requested execution cannot accept input; no message was sent.')
  } else {
    // Ordinary caller limits bound this traversal; exhaustion stops before any
    // delivery. An incomplete page is never treated as absence of older work.
    const items = []
    let page = await tools["machine.execution.list"]({limit: 32})
    const roots = page
    for (;;) {
      items.push(...page.items)
      if (!page.more) break
      const next = await tools["machine.execution.list"]({limit: 32, after: page.cursor})
      if (next.cursor === page.cursor) throw new Error('Work discovery did not advance; no message was sent.')
      page = next
    }
    // A recipient is another conversation that accepts input. The caller's own
    // steps and Tool work have no input port, so they are never offered.
    const candidates = items.filter(item => item.instance !== roots.caller.instance && item.acceptsInput
      && item.latest === item.executionId && ['running', 'idle', 'completed'].includes(item.status))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const work = await choose('work', candidates, workEvidence)
    if (work.ambiguous) return {decision: 'clarify', reason: 'Several existing tasks match this request; identify the intended project.'}
    selected = work.selected
    if (!selected) {
      const startable = roots.targets.filter(target => target.startable && target.target !== roots.caller.target)
      const agents = []
      let cursor
      for (;;) {
        const snapshot = await tools["machine.catalog.read"]({query: {path: '$.machine.agents', limit: 32, ...(cursor ? {cursor} : {})}})
        const page = snapshot.values['$.machine.agents']
        for (const agent of page.items) {
          const target = startable.find(target => target.target === agent.target && target.agents.includes(agent.id))
          if (agent.status === 'available' && target) agents.push({...agent, destination: target.id})
        }
        if (!page.next) break
        if (page.next === cursor) throw new Error('Agent discovery did not advance; no message was sent.')
        cursor = page.next
      }
      // Configured exports retain their own declared purposes; no reserved name.
      agents.push(...startable.filter(target => target.configured && !target.agents.length)
        .map(target => ({id: target.id, destination: target.id, name: target.name,
          description: target.description, conversation: target.conversation})))
      const agent = await choose('agent', agents, item => ({name: item.name, title: item.title ?? item.name, description: item.description}))
      if (agent.ambiguous || !agent.selected) return {decision: 'clarify', reason: 'No uniquely requested available recipient was found.'}
      destination = agent.selected
    }
  }
  // The model authors the handoff, never binary data. Reuse original Content
  // parts so files retain their exact identity and ordinary recipient scope.
  const originals = Array.isArray(request) ? request : [request]
  const parts = originals.flatMap(value => value && typeof value === 'object' && Array.isArray(value.parts) ? value.parts : [])
  const content = parts.some(part => !Object.hasOwn(part, 'text'))
    ? {parts: [{text: input.message}, ...parts]} : input.message
  // A handoff is a long-running call: it stays open until the recipient settles
  // and returns that answer, so the caller works exactly while it is owed.
  const answer = async (execution, after, conversation) => {
    const filter = {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}
    const {subscriptionId} = await tools["machine.execution.subscribe"]({execution, after, output: true, settled: true,
      ...(conversation ? {filter} : {}), messages: 1})
    let notice
    do notice = await port.receive(); while (notice.correlation !== subscriptionId)
    const observed = await tools["machine.execution.inspect"]({execution: notice.content.execution,
      ...(notice.content.type === 'execution.output' ? {sequence: notice.content.sequence} : {})})
    return {status: observed.status, answer: observed.output ?? null, ...(observed.outcome ? {outcome: observed.outcome} : {})}
  }
  if (!destination && !selected) throw new Error('No retained destination was selected; no message was sent.')
  // The person sees who now works on the request while it is owed.
  port.emit('Asking ' + (destination ? destination.title ?? destination.name : selected.agent?.title ?? selected.description), 'progress')
  // A conversation takes every message through its port, its first one included,
  // so each side shows who asked what. Other work takes the request as input.
  const invoked = destination && !destination.conversation
  const instance = destination ? (await tools["machine.execution.start"]({target: destination.destination,
    ...(invoked ? {input: content} : {})})).executionId : selected.instance
  const receipt = invoked ? {executionId: instance, sequence: 0}
    : await tools["machine.execution.send"]({execution: instance, instance: true, content})
  return {decision: destination ? 'start' : 'continue', ...(destination ? {agent: destination.id} : {}),
    reference: {kind: 'instance', id: instance}, ...receipt,
    ...await answer(receipt.executionId, receipt.sequence, destination ? destination.conversation : selected.conversation)}
}
