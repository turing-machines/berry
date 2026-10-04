import { assemblyConfiguration, buildAssembly, openAssembly, startAssembly } from './assembly.ts'
import { HostComponents } from './components.ts'
import { Host } from './host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import {AssemblyStatus} from './assembly-status.ts'
import {usageResource} from './usage.ts'
import {hostConfiguration} from './host-configuration.ts'

const args = process.argv.slice(2)
const bundleIndex = args.indexOf('--bundle')
const bundlePath = bundleIndex < 0 ? undefined : args.splice(bundleIndex, 2)[1]
const [state, declaration, workspace, ...extra] = args
let installed: HostComponents | undefined
let host: Host | undefined
try {
  if (!state || extra.length || bundleIndex >= 0 && (!bundlePath || declaration)
    || args.some(value => value.startsWith('--'))) throw new Error('Usage: npm start -- <state-file> [assembly.yaml] [workspace] | <state-file> --bundle <bundle>')
  const token = process.env.BERRY_SERVER_TOKEN
  if (!token) throw new Error('BERRY_SERVER_TOKEN is required')
  const port = Number(process.env.BERRY_SERVER_PORT ?? '8080')
  const bytes = bundlePath ? readFileSync(bundlePath)
    : await buildAssembly(declaration ?? fileURLToPath(new URL('../assemblies/assistant.yaml', import.meta.url)))
  installed = await new HostComponents({ workspace: workspace ?? process.cwd(), state, ...hostConfiguration(process.env),
    credentials: [['openrouter', process.env.OPENROUTER_API_KEY], ['anthropic', process.env.ANTHROPIC_API_KEY], ['serper', process.env.SERPER_API_KEY]].flatMap(([component, value]) => value ? [{component: component!, name: 'imported.' + component, destination: (component === 'serper' ? 'search:' : 'model:') + component, value}] : []),
    environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
      ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'PATHEXT'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])) } }, undefined, assemblyConfiguration(bytes)).open()
  const { machine, assembly } = await openAssembly(state, bytes, installed, {}, fetch, installed.code, undefined, installed.files, process.env.BERRY_BUDGET_USD)
  let executionId: string | undefined
  try {
    executionId = (await startAssembly(machine, assembly, Date.now()))
    host = new Host(machine, { entry: assembly.entry, limits: assembly.limits, token,
      ...(process.env.BERRY_CLIENT_ORIGIN === undefined ? {} : { clientOrigin: process.env.BERRY_CLIENT_ORIGIN }),
      ...(executionId === undefined ? {} : { executionId }) }, new SystemClock(), [...installed.resources(machine), new AssemblyStatus(assembly, new SystemClock()), usageResource(assembly.usage)])
  } catch (error) {
    await machine.close()
    throw error
  }
  const stop = () => { void host!.close() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const url = await host.listen(port)
    console.log(JSON.stringify({ url, machineId: machine.id, ...(executionId === undefined ? {} : { executionId }) }))
    await host.closed
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Host failed')
  process.exitCode = 1
} finally {
  try {
    try { await host?.close() }
    finally { await installed?.close() }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Host cleanup failed')
    process.exitCode = 1
  }
}
