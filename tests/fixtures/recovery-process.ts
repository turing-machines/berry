import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../../composition/compose.ts'
import {Host} from '../../composition/host.ts'
import {models} from '../../composition/models.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {composeRoutines} from '../../composition/native.ts'
import {parseRoutine} from '../../native/parse.ts'
import type {Binding} from '../../machine/control/step.ts'

const [mode, path, endpoint, previous] = process.argv.slice(2)
if (!path || !endpoint || !process.send) throw new Error('Missing recovery witness arguments')
const clock = new SystemClock()
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture-key'},
  (_url, init) => fetch(endpoint, init), ['openrouter-deepseek-v4.1-flash-stream'])
const port = {input: true, output: true, limits: {messages: 128, bytes: 65536, pending: 16}}
const machine = await compose(path, machine => {
  const effect: Binding = {id: 'effect', version: '1', tool: {
    definition: {name: 'effect', description: 'Record a durable effect', input: {type: 'object'}},
    async execute() {
      const prior = await machine.state!.get('test', 'effects')
      return {isError: false, content: await machine.state!.set('test', 'effects', prior.version, Number(prior.value ?? 0) + 1)}
    }}}
  const child = composeRoutines([parseRoutine(`---
name: worker
description: Complete the task with one durable effect.
model:
  select:
    operation: generation
    interaction: stream
tools:
  - effect
port:
  input: false
  output: true
  limits:
    messages: 128
    bytes: 65536
    pending: 1
next: reviewer
---
Record the effect exactly once, then hand the task over.
`), parseRoutine(`---
name: reviewer
description: Finish the handed-over task.
permissions: []
model:
  select:
    operation: generation
    interaction: stream
port:
  input: false
  output: true
  limits:
    messages: 128
    bytes: 65536
    pending: 1
---
Return READY.
`)], catalog, [effect], ['effect', 'reviewer', 'openrouter-deepseek-v4.1-flash-stream']).routines
  // The child is a two-position chain with an allowance of its own; the kill lands in its second position.
  const worker = child.find(item => item.binding.id === 'worker')!
  const root: Binding = {id: 'main', version: '1', port, definition: {name: 'main', description: 'Retained parent'},
    step: ({state, results, messages}) => state === null
      ? {state: {accepted: true}, consume: [], calls: [{target: worker.binding.id, args: 'Complete the durable task', output: true,
        limits: {calls: 8, steps: 24, concurrency: 1, timeout: 60000}}]}
      : {state, consume: results.map(r => r.id), consumeMessages: messages.map(m => m.id), calls: [],
        result: {status: 'completed', content: {child: results[0]!.outcome, messages}}}}
  return [...catalog.bindings, effect, ...child.map(item => item.binding), root]
}, 2)
const permissions = ['worker', 'reviewer', 'effect', 'openrouter-deepseek-v4.1-flash-stream']
const allowance = {calls: 32, steps: 64, concurrency: 2, timeout: 60000}
const id = mode === 'start'
  ? await machine.start('main', 'Original input', permissions, {...allowance, deadline: clock.now() + allowance.timeout}) : previous!
const host = new Host(machine, {entry: {target: 'main', permissions}, token: 'r'.repeat(32), limits: allowance}, clock)
await host.listen()
try {
  const until = Date.now() + 20000
  if (mode === 'start') {
    while (!(await machine.read(id)).records.some(r => r.content === 'Already visible.')) {
      if (machine.inspect(id).outcome || Date.now() > until) throw new Error('Partial stream was not retained: ' + JSON.stringify(machine.executions.map(execution => ({id: execution.id, outcome: execution.outcome, calls: execution.calls.map(call => ({name: call.target?.definition.name, outcome: call.outcome}))}))))
      await delay(5)
    }
    await machine.send(id, {id: 'follow-up', content: 'Keep this queued input'})
    process.send!({type: 'checkpoint', id, machineId: machine.id, executions: machine.executions.map(e => e.id),
      calls: machine.executions.flatMap(e => e.calls.map(c => c.id))})
    await new Promise(() => {})
  } else {
    while (!machine.inspect(id).outcome) {
      if (Date.now() > until) throw new Error('Automatic recovery did not complete')
      await delay(5)
    }
    const nested = machine.executions.find(e => e.parentCallId !== null)!
    process.send!({type: 'result', machineId: machine.id, executions: await Promise.all(machine.executions.map(view => machine.details(view.id))),
      view: await machine.read(id), effects: await machine.state!.get('test', 'effects'), unresolved: machine.unresolvedCalls.length,
      child: {id: nested.id, allowance: nested.allowance, limits: nested.limits, position: nested.position?.target.definition.name ?? null,
        calls: nested.calls.map(c => c.target?.definition.name)}})
  }
} finally {
  await host.close()
  process.disconnect()
}
