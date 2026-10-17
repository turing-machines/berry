---
name: route
description: Decide whether the person's messages to a conversation are answered in it, continue work it routed earlier, or start new work in a thread with this agent or in a session of another agent. Delivers the messages to where it decides; answers return as thread.output messages.
language: javascript
input:
  type: object
  properties:
    messages:
      type: array
      minItems: 1
      items:
        type: object
        properties:
          id: {type: string}
          text: {type: string}
          content: {}
        required: [id, text, content]
        additionalProperties: false
      description: The person's messages, as they were sent, with their identities and their text.
    recent:
      type: array
      items:
        type: object
      description: The conversation's recent exchanges, oldest first, as text.
  required:
    - messages
    - recent
  additionalProperties: false
output:
  type: object
tools:
  - machine.session.read
  - machine.session.state.read
  - machine.session.state.write
  - machine.thread.read
  - machine.catalog.read
  - machine.thread.spawn
  - machine.thread.send
  - machine.session.open
  - machine.thread.subscribe
  - route_choice
  - agent_choice
---
const preview = text => text.replace(/\s+/g, ' ').trim().slice(0, 200)
const parts = content => typeof content === 'string' ? [{text: content}] : content.parts

// Work routed to a thread starts from the exchange the request came from, so
// that it need not ask what was already said; the person's messages follow,
// forwarded as they sent them. A thread continues from its own record, but a
// follow-up still carries the last two exchanges: "the café one" or "yes, do
// it" means what this conversation just said, which the thread did not see.
function context(recent) {
  const lines = recent.flatMap(turn => [...turn.messages.map(text => 'Person: ' + text.slice(0, 600)),
    ...(turn.response.trim() ? ['Agent: ' + turn.response.slice(0, 600)] : [])])
  return lines.length ? {content: 'Earlier in the conversation the next request comes from:\n' + lines.join('\n')} : {}
}
// An agent that is not a conversation takes the request as its input: the
// exchange it came from, then every original part.
const brief = (messages, earlier) => ({parts: [...earlier ? [{text: earlier}] : [], ...messages.flatMap(message => parts(message.content))]})

// Public agents available now, with whether each is this conversation's own.
async function agents(tools, own) {
  const found = []
  let cursor
  for (;;) {
    const snapshot = await tools['machine.catalog.read']({query: {path: '$.machine.agents', limit: 32, ...(cursor ? {cursor} : {})}})
    const page = snapshot.values['$.machine.agents']
    for (const agent of page.items) if (agent.status === 'available')
      found.push({id: agent.id, name: agent.name, title: agent.title ?? agent.name, description: agent.description,
        conversation: agent.conversation, own: agent.id === own})
    if (!page.next) break
    if (page.next === cursor) throw new Error('Agent discovery did not advance; nothing was started.')
    cursor = page.next
  }
  return found
}

// Sessions of other agents this conversation routed work to, latest first.
// They are independent sessions, so this conversation remembers them itself.
const opened = 'threads.sessions'
async function remember(tools, session) {
  // A concurrent write by this conversation's own threads wins a race; read again.
  for (let attempt = 0; attempt < 4; attempt++) {
    const saved = await tools['machine.session.state.read']({key: opened})
    const value = [session, ...(saved.value ?? []).filter(item => item !== session)].slice(0, 32)
    if (await tools['machine.session.state.write']({key: opened, version: saved.version, value}).then(() => true, () => false)) return
  }
  throw new Error('The opened session could not be remembered; it keeps working and answers here.')
}

// Each settled answer of the thread, and each end of its work, returns here;
// a new session is observed from its beginning, other work from now.
const observe = (tools, thread, conversation, after) => tools['machine.thread.subscribe']({thread, output: true, settled: true, messages: 128,
  ...(after === undefined ? {} : {after}), ...(conversation ? {filter: {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}} : {})})

export default async function (input, tools) {
  // A thread answers what is written in it; it routes nothing further.
  const self = await tools['machine.session.read']({})
  if (self.thread !== self.session) return {route: 'here'}
  const request = input.messages.map(message => message.text).join('\n\n'), forward = input.messages.map(message => message.id)
  const session = await tools['machine.thread.read']({thread: self.session, limit: 1})
  // The other agents' purposes decide too: a question about data another agent
  // keeps, or work it does, is that agent's even when it is short.
  const available = await agents(tools, session.agent?.id)
  const others = available.filter(item => !item.own).map(item => ({title: item.title, description: String(item.description ?? '').slice(0, 400)}))
  // Open work this conversation routed earlier: its own threads and the
  // sessions it opened, latest first.
  const routed = [...self.threads.filter(item => item.thread !== self.session && !item.closed && item.status !== 'terminated').map(item => item.thread).reverse(),
    ...(await tools['machine.session.state.read']({key: opened})).value ?? []]
  // Status, request and recent previews follow the communication grant; no
  // message page is needed, so another agent's own grant is not required here.
  const threads = []
  for (const id of routed) {
    const work = await tools['machine.thread.read']({thread: id}).catch(() => undefined)
    if (work?.acceptsInput) threads.push({id, title: work.agent?.title ?? work.description, status: work.status, conversation: work.conversation,
      observed: work.subscriptions.some(item => item.status === 'active' || item.status === 'blocked'),
      request: work.request?.preview ?? '', recent: work.recent.slice(-4).map(item => ({direction: item.direction, preview: item.preview}))})
  }
  // Threads are compared eight at a time, latest first; the thread a batch
  // chose competes in the next one. Without a chosen thread, the first
  // batch's decision to answer here or start new work holds.
  let decision, chosen = null
  for (let offset = 0; offset === 0 || offset < threads.length;) {
    const batch = chosen === null ? [] : [chosen]
    while (batch.length < 8 && offset < threads.length) batch.push(threads[offset++])
    const choice = await tools.route_choice({request, recent: input.recent, agents: others, threads: batch.map(({id, conversation, observed, ...thread}) => thread)})
    if (choice === 'ambiguous') return {route: 'here', notice: 'This message may continue several threads: '
      + batch.map(item => item.title).join(', ') + '. Ask the person which one they mean, in one short question.'}
    if (choice === 'here' || choice === 'new') {chosen = null; decision ??= choice; if (!threads.length) break; continue}
    // A label beyond this batch names no thread; the person is asked which one.
    const index = Number(choice.slice('thread_'.length)) - 1
    if (!/^thread_[1-8]$/.test(choice) || !batch[index]) return {route: 'here', notice: 'This message may continue several threads: '
      + threads.map(item => item.title).join(', ') + '. Ask the person which one they mean, in one short question.'}
    chosen = batch[index]
  }
  if (chosen) {
    // Answers return here while this conversation observes the thread; an
    // observation that ended, such as at its deadline, is renewed first.
    if (!chosen.observed) await observe(tools, chosen.id, chosen.conversation)
    await tools['machine.thread.send']({thread: chosen.id, forward, ...context(input.recent.slice(-2))})
    return {route: 'thread', thread: chosen.id, title: chosen.title, request: preview(request)}
  }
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
  const {content: earlier} = context(input.recent)
  // Work no other agent fits is this conversation's own: a thread of this
  // session, a sub-agent with this agent and a fresh context.
  if (!agent || agent.own) {
    const {thread} = await tools['machine.thread.spawn']({forward, ...(earlier ? {message: earlier} : {})})
    return {route: 'thread', thread, title: session.agent?.title ?? session.description, request: preview(request)}
  }
  // Another agent's work runs in that agent's own session; its answers return here.
  const started = await tools['machine.session.open']({agent: agent.id, ...(agent.conversation ? {} : {input: brief(input.messages, earlier)})}).catch(error => ({error}))
  if (started.error) return {route: 'here', notice: `${agent.title} could not take this work (${started.error.message ?? started.error}), so do it here.`}
  await observe(tools, started.session, agent.conversation, 0)
  if (agent.conversation) await tools['machine.thread.send']({thread: started.session, forward, ...context(input.recent)})
  await remember(tools, started.session)
  return {route: 'thread', thread: started.session, title: agent.title, request: preview(request)}
}
