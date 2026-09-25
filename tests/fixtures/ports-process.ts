import { setTimeout } from 'node:timers/promises'
import { FileStore } from '../../adapters/stores/file.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { Control } from '../../machine/control/control.ts'
import type { Binding } from '../../machine/control/step.ts'
import { History } from '../../machine/history/history.ts'
import type { Json } from '../../machine/history/value.ts'
import { Machine } from '../../machine/machine.ts'
import type { PortDefinition } from '../../machine/ports/port.ts'

// Controlled HTTP executor protocol for the integration witness only.
const [mode, path, endpoint, existingId] = process.argv.slice(2)
if (!mode || !path || !endpoint) throw new Error('Missing port witness arguments')
const port: PortDefinition = { input: true, output: true, limits: { messages: 16, bytes: 16_384, pending: 2 } }
const ask: Binding = { id: 'ask', version: '1', port,
  definition: { name: 'ask', description: 'Durable input-wait witness', output: { type: 'object' } },
  step: ({ state, messages }) => state === null
    ? { state: 'waiting', consume: [], calls: [], wait: true, updates: [
      { kind: 'progress', content: { completed: 1 } }, { kind: 'message', content: 'Which format?' }] }
    : { state: 'done', consume: [], calls: [], consumeMessages: messages.map(m => m.id),
      updates: [{ kind: 'message', content: 'Answer received' }], result: { status: 'completed', content: { answer: messages[0]!.content } } },
}
const worker: Binding = { id: 'worker', version: '1', port, tool: {
  definition: { name: 'worker', description: 'Controlled external HTTP executor', output: { type: 'object' } },
  async execute(args, call) {
    const response = await fetch(`${endpoint}/task`, { method: 'POST', signal: call.signal,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: call.id, input: args }) })
    if (!response.ok || !response.body) throw new Error('Executor did not open a stream')
    let buffer = ''
    const decoder = new TextDecoder()
    for await (const bytes of response.body) {
      buffer += decoder.decode(bytes, { stream: true })
      if (buffer.length > 16_384) throw new Error('Executor fixture exceeded its buffer bound')
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0, index)) as { id: string; type: string; content: Json }
        buffer = buffer.slice(index + 1)
        if (event.type === 'result') return { isError: false, content: event.content }
        call.port!.emit({ id: event.id, kind: event.type === 'progress' ? 'progress' : 'message', content: event.content })
        if (event.type === 'input_required') {
          const answer = await call.port!.receive()
          const accepted = await fetch(`${endpoint}/answer`, { method: 'POST', signal: call.signal,
            headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: call.id, answer }) })
          if (!accepted.ok) throw new Error('Executor rejected the answer')
          await accepted.text()
        }
      }
    }
    throw new Error('Executor disconnected without a result')
  },
} }
const main: Binding = { id: 'main', version: '1', definition: { name: 'main', description: 'Invoke external executor', output: { type: 'object' } },
  step: ({ state, results }) => state === null
    ? { state: 'working', consume: [], calls: [{ target: 'worker', args: 'Prepare a report' }] }
    : { state: 'done', consume: results.map(r => r.id), calls: [], result: results[0]!.outcome },
}
const control = new Control(new History(new FileStore(path), () => 'ports-witness'), [ask, worker, main], new SystemClock(), 1)
const machine = new Machine(control)
try {
  const native = mode.startsWith('native-')
  const starting = ['native-start', 'worker-complete', 'worker-cancel', 'worker-disconnect'].includes(mode)
  const id = starting ? machine.start(native ? 'ask' : 'main', undefined, native ? [] : ['worker'],
    { calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 20_000 }) : existingId!
  if (mode === 'native-start') {
    control.pump()
    console.log(JSON.stringify({ id, page: machine.read(id) }))
  } else if (mode === 'native-input') {
    const receipt = machine.send(id, { id: 'answer-1', content: { format: 'JSON' } })
    console.log(JSON.stringify({ id, receipt, page: machine.read(id), steps: machine.inspect(id).steps }))
  } else if (mode === 'native-resume') {
    const receipt = machine.send(id, { id: 'answer-1', content: { format: 'JSON' } })
    const result = await machine.run(id)
    console.log(JSON.stringify({ id, receipt, result, page: machine.read(id), steps: machine.inspect(id).steps }))
  } else if (mode === 'worker-resume') {
    const result = await machine.run(id)
    console.log(JSON.stringify({ id, result, page: machine.read(machine.inspect(id).calls[0]!.id) }))
  } else {
    const running = machine.run(id)
    const end = Date.now() + 5_000
    let callId: string | undefined
    for (;;) {
      callId = machine.inspect(id).calls[0]?.id
      if (callId && machine.read(callId).records.some(m => m.id === 'question-1')) break
      if (Date.now() >= end || machine.inspect(id).outcome) throw new Error('Executor did not ask its question')
      await setTimeout(5)
    }
    const before = machine.read(callId)
    if (mode === 'worker-disconnect') {
      console.log(JSON.stringify({ id, before }))
      await running // The parent kills this process after the committed question.
    } else {
      if (mode === 'worker-cancel') machine.cancel(id)
      else machine.send(callId, { id: 'answer-1', content: { format: 'JSON' } })
      const result = await running
      console.log(JSON.stringify({ id, before, result, page: machine.read(callId) }))
    }
  }
} finally { machine.close() }
