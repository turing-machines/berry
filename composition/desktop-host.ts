import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { components } from './components.ts'
import { loadAssembly, startAssembly } from './assembly.ts'
import { compose } from './compose.ts'
import { Server } from '../server/http.ts'
import { SystemClock } from '../adapters/clock/system.ts'

const [directory, origin] = process.argv.slice(2)
if (!directory || !origin || !process.send) throw new Error('Desktop host requires a parent IPC channel')
const endpoint = join(directory, 'connection.json')
let host: Server | undefined, installed: Awaited<ReturnType<typeof components>> | undefined
let stopping = false
const stop = () => { stopping = true; void host?.close() }
process.on('disconnect', stop)
process.on('message', message => { if ((message as { type?: string })?.type === 'stop') stop() })
try {
  const boot = await new Promise<{ credentials: Record<string, string>; browserEndpoint: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Desktop initialization timed out')), 15000)
    process.once('message', message => {
      clearTimeout(timeout)
      const boot = message as { type?: string; credentials?: Record<string, string>; browserEndpoint?: string }
      if (boot.type !== 'boot' || !boot.credentials || !boot.browserEndpoint) reject(new Error('Desktop initialization was not supplied'))
      else resolve({ credentials: boot.credentials, browserEndpoint: boot.browserEndpoint })
    })
  })
  if (stopping) throw new Error('Desktop startup was cancelled')
  const workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
  mkdirSync(workspace, { recursive: true })
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT', 'LANG', 'LC_ALL'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
  installed = await components({ workspace, state, environment, browser: { headless: false, cdpEndpoint: boot.browserEndpoint } })
  const assembly = loadAssembly(fileURLToPath(new URL('../assemblies/assistant.yaml', import.meta.url)), installed.bindings, boot.credentials, fetch)
  const machine = compose(state, assembly.bindings, assembly.limits.concurrency)
  const token = randomBytes(32).toString('hex')
  try {
    const executionId = startAssembly(machine, assembly, Date.now(), true)
    host = new Server(machine, { entry: assembly.entry, limits: assembly.limits, token, clientOrigin: origin,
      ...(executionId ? { executionId } : {}) }, new SystemClock(), installed.resources)
  } catch (error) { machine.close(); throw error }
  const url = await host.listen(Number(process.env.BERRY_SERVER_PORT ?? '17890'))
  if (stopping) await host.close()
  else {
    const connection = { url, token, machineId: machine.id, pid: process.pid }
    mkdirSync(dirname(endpoint), { recursive: true, mode: 0o700 })
    writeFileSync(endpoint + '.tmp', JSON.stringify(connection), { mode: 0o600 })
    renameSync(endpoint + '.tmp', endpoint)
    process.send!({ type: 'ready', connection })
  }
  await host.closed
} catch (error) {
  if (process.connected) process.send!({ type: 'failed', message: error instanceof Error ? error.message : 'Local machine failed' })
  process.exitCode = 1
} finally {
  try { await host?.close() } finally { await installed?.close() }
  try { if (JSON.parse(readFileSync(endpoint, 'utf8')).pid === process.pid) unlinkSync(endpoint) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') process.exitCode = 1 }
  if (process.connected) process.disconnect()
}
