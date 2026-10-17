---
name: route
description: Decide whether the person's messages to a conversation are answered in it, start a new thread with an available agent, or continue one of the conversation's open threads. Opens a new thread; it delivers nothing.
language: javascript
input:
  type: object
  properties:
    messages:
      type: array
      minItems: 1
      items: {}
      description: The person's messages, as they were sent.
    recent:
      type: array
      items:
        type: object
      description: The conversation's recent exchanges, oldest first, as text.
    threads:
      type: array
      items:
        type: string
      description: The instances of this conversation's threads, latest first.
  required:
    - messages
    - recent
    - threads
  additionalProperties: false
output:
  type: object
tools:
  - machine.instance.read
  - machine.execution.inspect
  - machine.execution.list
  - machine.catalog.read
  - machine.execution.start
  - route_choice
  - agent_choice
---
const textOf = content => typeof content === 'string' ? content
  : content && Array.isArray(content.parts) ? content.parts.map(part => typeof part.text === 'string' ? part.text
    : '[' + (part.filename ?? part.mediaType ?? 'file') + ']').join('\n')
  : JSON.stringify(content)
const preview = text => text.replace(/\s+/g, ' ').trim().slice(0, 200)
const parts = content => typeof content === 'string' ? [{text: content}] : content.parts

// A new thread starts from the request and the exchange it came from, with
// every original file, so that it need not ask what was already said. A thread
// continues from its own record, but a follow-up still carries the last two
// exchanges: "the café one" or "yes, do it" means what this conversation just
// said, which the thread did not see.
function brief(messages, request, recent) {
  const lines = recent.flatMap(turn => [...turn.messages.map(text => 'Person: ' + text.slice(0, 600)),
    ...(turn.response.trim() ? ['Agent: ' + turn.response.slice(0, 600)] : [])])
  const text = lines.length ? request + '\n\nEarlier in the conversation this request comes from:\n' + lines.join('\n') : request
  const files = messages.flatMap(parts).filter(part => typeof part.text !== 'string')
  return files.length ? {parts: [{text}, ...files]} : text
}

async function agents(tools) {
  const listed = await tools['machine.execution.list']({limit: 1})
  const startable = listed.targets.filter(target => target.startable)
  const found = []
  let cursor
  for (;;) {
    const snapshot = await tools['machine.catalog.read']({query: {path: '$.machine.agents', limit: 32, ...(cursor ? {cursor} : {})}})
    const page = snapshot.values['$.machine.agents']
    for (const agent of page.items) {
      const target = startable.find(target => target.target === agent.target && target.agents.includes(agent.id))
      if (agent.status === 'available' && target) found.push({name: agent.name, title: agent.title ?? agent.name,
        description: agent.description, destination: target.id, conversation: target.conversation, own: target.target === listed.caller.target})
    }
    if (!page.next) break
    if (page.next === cursor) throw new Error('Agent discovery did not advance; nothing was started.')
    cursor = page.next
  }
  // Configured exports keep their own declared purposes; no reserved name.
  return [...found, ...startable.filter(target => target.configured && !target.agents.length).map(target => ({name: target.name,
    title: target.name, description: target.description, destination: target.id, conversation: target.conversation,
    own: target.target === listed.caller.target}))]
}

export default async function (input, tools) {
  // A thread answers what is written in it; it routes nothing further.
  const self = await tools['machine.instance.read']({})
  if (self.opening === 'message') return {route: 'here'}
  const request = input.messages.map(textOf).join('\n\n')
  // The other agents' purposes decide too: a question about data another agent
  // keeps, or work it does, is that agent's even when it is short.
  const available = await agents(tools)
  const others = available.filter(item => !item.own).map(item => ({title: item.title, description: String(item.description ?? '').slice(0, 400)}))
  const threads = []
  for (const id of input.threads) {
    const work = await tools['machine.execution.inspect']({execution: id, instance: true}).catch(() => undefined)
    if (work?.acceptsInput) threads.push({id, title: work.agent?.title ?? work.description, status: work.status,
      request: work.request?.preview ?? '', recent: work.recent.slice(-4).map(item => ({direction: item.direction, preview: item.preview}))})
  }
  // Threads are compared eight at a time, latest first; the thread a batch
  // chose competes in the next one. Without a chosen thread, the first
  // batch's decision to answer here or start new work holds.
  let decision, chosen = null
  for (let offset = 0; offset === 0 || offset < threads.length;) {
    const batch = chosen === null ? [] : [chosen]
    while (batch.length < 8 && offset < threads.length) batch.push(threads[offset++])
    const choice = await tools.route_choice({request, recent: input.recent, agents: others, threads: batch.map(({id, ...thread}) => thread)})
    if (choice === 'ambiguous') return {route: 'here', notice: 'This message may continue several threads: '
      + batch.map(item => item.title).join(', ') + '. Ask the person which one they mean, in one short question.'}
    if (choice === 'here' || choice === 'new') {chosen = null; decision ??= choice; if (!threads.length) break; continue}
    // A label beyond this batch names no thread; the person is asked which one.
    const index = Number(choice.slice('thread_'.length)) - 1
    if (!/^thread_[1-8]$/.test(choice) || !batch[index]) return {route: 'here', notice: 'This message may continue several threads: '
      + threads.map(item => item.title).join(', ') + '. Ask the person which one they mean, in one short question.'}
    chosen = batch[index]
  }
  if (chosen) return {route: 'thread', thread: chosen.id, title: chosen.title, request: preview(request),
    message: brief(input.messages, request, input.recent.slice(-2))}
  if (decision === 'here') return {route: 'here'}
  // The previous winner competes with each following batch of eight.
  let agent = available.length === 1 ? available[0] : null
  for (let offset = 0; available.length > 1 && offset < available.length;) {
    const batch = agent === null ? [] : [agent]
    while (batch.length < 8 && offset < available.length) batch.push(available[offset++])
    const choice = await tools.agent_choice({request, recent: input.recent,
      options: batch.map(item => ({name: item.name, title: item.title, description: item.description}))})
    if (choice === 'none') {agent = null; continue}
    const index = Number(choice.slice('option_'.length)) - 1
    if (!/^option_[1-8]$/.test(choice) || !batch[index]) throw new Error('The classifier selected an unavailable agent; nothing was started.')
    agent = batch[index]
  }
  // Work no other agent fits is this conversation's own agent's, in a thread.
  agent ??= available.find(item => item.own)
  if (!agent) return {route: 'here', notice: 'No available agent can take this work as a thread, so do it here.'}
  const content = brief(input.messages, request, input.recent)
  // A conversation takes its first message through its port; other work takes it as input.
  const started = await tools['machine.execution.start']({target: agent.destination, ...(agent.conversation ? {} : {input: content})})
  return {route: 'thread', thread: started.executionId, title: agent.title, request: preview(request),
    ...(agent.conversation ? {message: content} : {})}
}
