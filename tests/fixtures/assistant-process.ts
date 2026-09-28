import { components } from '../../composition/components.ts'
import { buildAssembly, openAssembly, startAssembly } from '../../composition/assembly.ts'
import { Host } from '../../composition/host.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { token } from './server-bindings.ts'

const [state, workspace, endpoint] = process.argv.slice(2)
if (!state || !workspace || !endpoint) throw new Error('Missing assistant witness arguments')
const installed = await components({ workspace, state, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' } })
const { assembly, machine } = await openAssembly(state, buildAssembly('assemblies/assistant.yaml'), installed.bind,
  { openrouter: 'fixture' }, (_url, init) => fetch(endpoint, init), installed.code, installed.environment)
const executionId = (await startAssembly(machine, assembly, Date.now()))!
const server = new Host(machine, { entry: assembly.entry, exports: assembly.exports, limits: assembly.limits, token, executionId }, new SystemClock())
process.once('SIGTERM', () => { void server.close() })
try {
  console.log(JSON.stringify({ url: await server.listen(), machineId: machine.id, executionId }))
  await server.closed
} finally {
  await server.close()
  await installed.close()
}
