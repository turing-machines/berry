import { HostComponents } from '../../composition/components.ts'
import { openAssembly, startAssembly } from '../../composition/assembly.ts'
import { readFileSync } from 'node:fs'
import { Host } from '../../composition/host.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { token } from './server-bindings.ts'

const [state, workspace, endpoint, bundle] = process.argv.slice(2)
if (!state || !workspace || !endpoint || !bundle) throw new Error('Missing assistant witness arguments')
const installed = await new HostComponents({ workspace, state, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' } }).open()
const { assembly, machine } = await openAssembly(state, readFileSync(bundle), installed,
  { openrouter: 'fixture' }, (_url, init) => fetch(endpoint, init), installed.code)
const executionId = (await startAssembly(machine, assembly, Date.now()))!
const server = new Host(machine, { entry: assembly.entry, entrySelection: assembly.entrySelection, startup: assembly.startup, limits: assembly.limits, token, executionId }, new SystemClock())
process.once('SIGTERM', () => { void server.close() })
try {
  console.log(JSON.stringify({ url: await server.listen(), machineId: machine.id, executionId }))
  await server.closed
} finally {
  await server.close()
  await installed.close()
}
