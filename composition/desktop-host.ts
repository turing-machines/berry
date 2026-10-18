import {DesktopKeyProtection} from './key-protection.ts'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import { buildAssembly } from './assembly.ts'
import {Reset, retainMachineSetup} from './reset.ts'
import {runHost} from './run-host.ts'
import {hostConfiguration} from './host-configuration.ts'
import {NodeLogging} from '../adapters/log/node.ts'
import {shareEgress} from '../adapters/http/egress.ts'
import {logError} from '../utils/log.ts'

shareEgress()

const [directory, origin] = process.argv.slice(2)
if (!directory || !origin || !process.send) throw new Error('Desktop host requires a parent IPC channel')
const endpoint = join(directory, 'connection.json')
const logging = new NodeLogging({service: 'desktop-runtime', file: join(directory, 'logs', 'runtime.jsonl'),
  ...(process.env.BERRY_ARTIFACT_ID ? {artifactId: process.env.BERRY_ARTIFACT_ID} : {}),
  ...(process.env.BERRY_LOG ? {level: process.env.BERRY_LOG} : {})})
const log = logging.log
let readable = false
const progress = (phase: string) => {
  if (phase.startsWith('reset-') || phase === 'components') readable = false
  log.scope('host').emit('info', 'host.startup', {phase, background: readable})
  if (process.connected) process.send!({ type: 'progress', phase, background: readable })
}
const stopped = new AbortController()
const stop = () => {
  log.emit('info', 'process.stop-requested')
  stopped.abort()
}
process.on('disconnect', stop)
process.on('message', message => { if ((message as { type?: string })?.type === 'stop') stop() })
try {
  const boot = await new Promise<{ credentials: Record<string, string>; keyProtection?: boolean; browserEndpoint: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Desktop initialization timed out')), 15000)
    process.once('message', message => {
      clearTimeout(timeout)
      const boot = message as { type?: string; credentials?: Record<string, string>; keyProtection?: boolean; browserEndpoint?: string }
      if (boot.type !== 'boot' || !boot.credentials || !boot.browserEndpoint) reject(new Error('Desktop initialization was not supplied'))
      else resolve({ credentials: boot.credentials, ...(boot.keyProtection ? {keyProtection: true} : {}), browserEndpoint: boot.browserEndpoint })
    })
  })
  if (stopped.signal.aborted) throw new Error('Desktop startup was cancelled')
  const workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT', 'LANG', 'LC_ALL', 'LC_CTYPE'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
  environment.PATH = dirname(process.execPath) + delimiter + (environment.PATH ?? '')
  const token = randomBytes(32).toString('hex')
  // A generation reset preserves its configured source. The distribution's
  // initialization default belongs to this host lifetime, not each reset.
  const started = log.time()
  const bytes = process.env.BERRY_MACHINE_CONFIG
    ? await buildAssembly(process.env.BERRY_MACHINE_CONFIG)
    : readFileSync(new URL('../assemblies/assistant/machine.bundle', import.meta.url))
  log.scope('assembly').emit('info', 'assembly.built', {outcome: 'completed', durationMs: log.elapsed(started), bytes: bytes.byteLength})
  await runHost({bundle: bytes, token, clientOrigin: origin, port: Number(process.env.BERRY_SERVER_PORT ?? '17890'),
    ...(process.env.BERRY_BUDGET_USD === undefined ? {} : {budgetUSD: process.env.BERRY_BUDGET_USD}),
    components: {workspace, state, environment, ...hostConfiguration(process.env), browserEndpoint: boot.browserEndpoint,
      credentialEnvironment: boot.credentials, ...(boot.keyProtection ? {keyProtection: new DesktopKeyProtection()} : {})},
    reset: new Reset(directory, retainMachineSetup, progress, log), progress,
    readable: async ({host, machine, url, channels}) => {
      const connection = {url, token, machineId: machine.id, pid: process.pid}
      mkdirSync(dirname(endpoint), {recursive: true, mode: 0o700})
      writeFileSync(endpoint + '.tmp', JSON.stringify(connection), {mode: 0o600})
      renameSync(endpoint + '.tmp', endpoint)
      const imports = await channels.find(resource => resource.name === 'secrets')!.read(new AbortController().signal) as {imports: readonly unknown[]}
      readable = true
      // The working folder travels with readiness, so the shell can show it without knowing its layout.
      process.send!({type: 'ready', connection, credentialsImported: imports.imports.length === 0, workspace})
      // Component imports block this thread for hundreds of milliseconds
      // at a time. The opening client reads what is open first (about 0.4 s
      // measured); activation starts when a request needs it, or after
      // half a second.
      await Promise.race([host.server.demanded, delay(500, undefined, {ref: false})])
    }}, stopped.signal, () => {}, log).closed
} catch (error) {
  log.emit('error', 'process.failed', logError(error))
  if (process.connected) process.send!({ type: 'failed', message: error instanceof Error ? error.message : 'Local machine failed' })
  process.exitCode = 1
} finally {
  try {
    try { if (JSON.parse(readFileSync(endpoint, 'utf8')).pid === process.pid) unlinkSync(endpoint) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') process.exitCode = 1 }
  } catch (error) {
    log.emit('error', 'process.cleanup-failed', logError(error)); process.exitCode = 1
  } finally {
    if (process.connected) process.disconnect()
    await logging.close()
  }
}
