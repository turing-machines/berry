import { loadAssembly, startAssembly } from './assembly.ts'
import { components } from './components.ts'
import { compose } from './compose.ts'
import { Server } from '../server/http.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { fileURLToPath } from 'node:url'

const [state, declaration, workspace, ...extra] = process.argv.slice(2)
let installed: Awaited<ReturnType<typeof components>> | undefined
let host: Server | undefined
try {
  if (!state || extra.length) throw new Error('Usage: npm start -- <state-file> [assembly.yaml] [workspace]')
  const token = process.env.BERRY_SERVER_TOKEN
  if (!token) throw new Error('BERRY_SERVER_TOKEN is required')
  const port = Number(process.env.BERRY_SERVER_PORT ?? '8080')
  installed = await components({ workspace: workspace ?? process.cwd(), state,
    environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
      ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'PATHEXT'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])) } })
  const assembly = loadAssembly(declaration ?? fileURLToPath(new URL('../assemblies/assistant.yaml', import.meta.url)), installed.bindings, {
    ...(process.env.OPENROUTER_API_KEY ? { openrouter: process.env.OPENROUTER_API_KEY } : {}),
    ...(process.env.ANTHROPIC_API_KEY ? { anthropic: process.env.ANTHROPIC_API_KEY } : {}),
  }, fetch)
  const machine = compose(state, assembly.bindings, assembly.limits.concurrency)
  let executionId: string | undefined
  try {
    executionId = startAssembly(machine, assembly, Date.now())
    host = new Server(machine, { entry: assembly.entry, limits: assembly.limits, token,
      ...(process.env.BERRY_CLIENT_ORIGIN === undefined ? {} : { clientOrigin: process.env.BERRY_CLIENT_ORIGIN }),
      ...(executionId === undefined ? {} : { executionId }) }, new SystemClock(), installed.resources)
  } catch (error) {
    machine.close()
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
  console.error(error instanceof Error ? error.message : 'Server failed')
  process.exitCode = 1
} finally {
  try {
    try { await host?.close() }
    finally { await installed?.close() }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Server cleanup failed')
    process.exitCode = 1
  }
}
