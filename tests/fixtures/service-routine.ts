// Framing and request/reply policy belong to authored code, outside the machine.
export const serviceRoutine = (name = 'receiver', expression = 'input') => [
  {path: `${name}.md`, content: String.raw`---
name: ${name}
description: Receive newline-delimited requests from an independently owned process.
language: javascript
input:
  type: object
  properties:
    service: {type: string}
    count: {type: integer}
  required: [service, count]
output: {type: array, items: {}}
tools: [connect_service, write_service, answer]
port:
  input: true
  output: false
  limits: {messages: 2048, bytes: 8388608, pending: 128}
---
export function step({state, input, results, messages}) {
  const next = state || {phase: 'connect', connection: null, buffer: '', queue: [], values: [], closed: false}
  const common = {state: next, consume: results.map(x => x.id), consumeMessages: messages.map(x => x.id), calls: []}
  for (const message of messages) {
    const value = message.content
    if (value.closed) next.closed = true
    if (value.output) next.buffer += value.output.stdout
  }
  let end
  while ((end = next.buffer.indexOf('\n')) !== -1) {
    next.queue.push(JSON.parse(next.buffer.slice(0, end)))
    next.buffer = next.buffer.slice(end + 1)
  }
  if (state === null) return {...common, calls: [{target: 'connect_service', args: {id: input.service}}]}
  for (const result of results) {
    if (result.outcome.status !== 'completed') return {...common, result: result.outcome}
    if (next.phase === 'connect') {next.connection = result.outcome.content.connection; next.phase = 'idle'}
    else if (next.phase === 'answer') {
      next.values.push(result.outcome.content)
      next.phase = 'write'
      return {...common, calls: [{target: 'write_service', args: {connection: next.connection, chars: JSON.stringify({result: result.outcome.content}) + '\n'}}]}
    } else if (next.phase === 'write') next.phase = 'idle'
  }
  if (next.values.length >= input.count && next.phase === 'idle') return {...common, result: {status: 'completed', content: next.values}}
  if (next.phase === 'idle' && next.queue.length) {
    next.phase = 'answer'
    return {...common, calls: [{target: 'answer', args: next.queue.shift()}]}
  }
  if (next.closed) return {...common, result: {status: 'failed', content: 'Service connection closed'}}
  return {...common, wait: true}
}`},
  {path: 'answer.md', content: `---
name: answer
description: An independently replaceable computation.
language: javascript
input: {}
output: {}
---
export function step({input}) {
  return {state: null, consume: [], calls: [], result: {status: 'completed', content: ${expression}}}
}`},
]
