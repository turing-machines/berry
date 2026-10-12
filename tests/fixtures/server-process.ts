import { appendFileSync } from 'node:fs'
import { compose } from '../../composition/compose.ts'
import { Host } from '../../composition/host.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import type { Binding } from '../../machine/control/step.ts'
import { ask, configuration } from './server-bindings.ts'
import {hostAgentLoader, installHostAgent} from './host-agent.ts'
import {testLog} from '../diagnostics.ts'

const [path, mode, effects] = process.argv.slice(2)
if (!path || !mode || !effects) throw new Error('Missing server witness arguments')
const worker: Binding = { id: 'worker', version: '1', port: ask.port!, tool: {
  definition: { name: 'worker', description: 'Record an external effect, then await input' },
  async execute(_args, call) {
    appendFileSync(effects, call.id + '\n')
    await call.port!.emit({ id: 'progress', kind: 'progress', content: 'External effect recorded' })
    await call.port!.receive()
    return { isError: false, content: 'done' }
  },
} }
const main: Binding = { id: 'main', version: '1', port: ask.port!,
  definition: { name: 'main', description: 'Observe an external effect' },
  step: ({ state, results }) => state === null
    ? { state: 'waiting', calls: [{ target: 'worker', output: true }], consume: [] }
    : { state: 'done', calls: [], consume: results.map(result => result.id), result: results[0]!.outcome },
}
const log = testLog()
const machine = await compose(path, [ask, worker, main], 2, {load: hostAgentLoader, log})
const entry = mode === 'native' ? configuration.entry : { target: 'main', permissions: ['worker'] }
await installHostAgent(machine, entry)
const server = new Host(machine, { ...configuration, entry }, new SystemClock(), undefined, undefined, undefined, log)
process.once('SIGTERM', () => { void server.close() })
console.log(JSON.stringify({ url: await server.listen(), machineId: machine.id }))
await server.closed
