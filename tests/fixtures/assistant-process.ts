import { components } from '../../composition/components.ts'
import { loadAssembly, startAssembly } from '../../composition/assembly.ts'
import { compose } from '../../composition/compose.ts'
import { Server } from '../../server/http.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { token } from './server-bindings.ts'

const [state, workspace, endpoint] = process.argv.slice(2)
if (!state || !workspace || !endpoint) throw new Error('Missing assistant witness arguments')
const installed = await components({ workspace, state, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' } })
const assembly = loadAssembly('assemblies/assistant.yaml', installed.bindings, { openrouter: 'fixture' },
  (_url, init) => fetch(endpoint, init))
const machine = await compose(state, assembly.bindings, assembly.limits.concurrency)
const executionId = (await startAssembly(machine, assembly, Date.now()))!
const server = new Server(machine, { entry: assembly.entry, limits: assembly.limits, token, executionId }, new SystemClock())
process.once('SIGTERM', () => { void server.close() })
try {
  console.log(JSON.stringify({ url: await server.listen(), machineId: machine.id, executionId }))
  await server.closed
} finally {
  await server.close()
  await installed.close()
}
