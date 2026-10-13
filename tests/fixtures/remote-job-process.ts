import {compose} from '../../composition/compose.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Json} from '../../machine/memory/value.ts'
import {setTimeout as delay} from 'node:timers/promises'

// A controlled external contract, not a shipped provider or another job owner.
// The external service alone owns job identity and cancellation completion.
const [mode, path, endpoint, account, previous, job] = process.argv.slice(2)
if (!mode || !['start', 'resume', 'observe', 'cancel'].includes(mode) || !path || !endpoint || !account || !process.send)
  throw new Error('Missing remote job witness arguments')
const clock = new SystemClock()
const request = async (route: string, call: Parameters<Tool['execute']>[1], method = 'GET', body?: Json): Promise<ToolResult | undefined> => {
  const response = await fetch(endpoint + route, {method, signal: call.signal,
    headers: {'content-type': 'application/json', 'x-account': account}, ...(body === undefined ? {} : {body: JSON.stringify(body)})})
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error('Remote job observation failed')
  return {isError: false, content: await response.json() as Json}
}
const submit: Tool = {definition: {name: 'submit_job', description: 'Submit the controlled job once'},
  async execute(args, call) {
    return (await request('/jobs', call, 'POST', {key: call.id, input: args as Json}))!
  },
  // This profile explicitly supports lookup by the original submission key.
  // A missing lookup is uncertainty, never permission to submit again.
  async recover(_args, call) {return request('/submissions/' + encodeURIComponent(call.id), call)},
}
const bindings: Binding[] = [
  {id: 'submit', version: 'remote-job:' + account, tool: submit},
  {id: 'observe', version: 'remote-job:' + account, tool: {
    definition: {name: 'observe_job', description: 'Observe the named external job'},
    async execute(args, call) {return (await request('/jobs/' + String(args), call))!},
  }},
  {id: 'cancel', version: 'remote-job:' + account, tool: {
    definition: {name: 'cancel_job', description: 'Request cancellation, without claiming the job stopped'},
    async execute(args, call) {return (await request('/jobs/' + String(args), call, 'DELETE'))!},
  }},
  {id: 'main', version: 'one', definition: {name: 'main', description: 'Exercise one external operation'},
    step: ({state, input, results}) => state === null
      ? {state: true, consume: [], calls: [input as {target: string; args: Json}]}
      : {state, calls: [], consume: results.map(result => result.id), ...(results[0] ? {result: results[0].outcome} : {})},
  },
]
const machine = await compose(path, () => bindings, 2)
try {
  const target = mode === 'start' ? 'submit' : mode
  const id = mode === 'resume' ? previous! : await machine.start('main', {target,
    args: mode === 'start' ? {task: 'Keep the original complete submission'} : job!},
  ['submit', 'observe', 'cancel'], {calls: 10, steps: 10, concurrency: 2, deadline: clock.now() + 120000})
  if (mode === 'start') {
    void machine.run(id).catch(error => {process.stderr.write(String(error)); process.exit(1)})
    const until = Date.now() + 10000
    while (!machine.inspect(id).calls.length) {
      if (Date.now() > until) throw new Error('Submission was not admitted')
      await delay(5)
    }
    process.send({type: 'checkpoint', id, machineId: machine.id, calls: machine.inspect(id).calls.map(call => call.id)})
    await new Promise(() => {})
  } else {
    await machine.run(id)
    process.send({type: 'result', id, machineId: machine.id, view: await machine.details(id), unresolved: machine.unresolvedCalls.length})
  }
} finally {
  await machine.close()
  process.disconnect()
}
