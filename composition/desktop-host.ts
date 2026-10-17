import {DesktopKeyProtection} from './key-protection.ts'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import { HostComponents } from './components.ts'
import { buildAssembly, openAssembly, startAssembly } from './assembly.ts'
import { Host } from './host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import {Reset, retainMachineSetup} from './reset.ts'
import {usageResource} from './usage.ts'
import {hostConfiguration} from './host-configuration.ts'
import {NodeLogging} from '../adapters/log/node.ts'
import {shareEgress} from '../adapters/http/egress.ts'
import {logError} from '../utils/log.ts'
import {IdleReopen} from './idle-reopen.ts'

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
  if (phase.startsWith('reset-')) readable = false
  log.scope('host').emit('info', 'host.startup', {phase, background: readable})
  if (process.connected) process.send!({ type: 'progress', phase, background: readable })
}
let host: Host | undefined, installed: HostComponents | undefined
let stopping = false
const stop = () => {
  stopping = true; log.emit('info', 'process.stop-requested')
  if (host) void host.close()
  else void installed?.close()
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
  if (stopping) throw new Error('Desktop startup was cancelled')
  const workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT', 'LANG', 'LC_ALL', 'LC_CTYPE'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
  environment.PATH = dirname(process.execPath) + delimiter + (environment.PATH ?? '')
  const token = randomBytes(32).toString('hex')
  const reset = new Reset(directory, retainMachineSetup, progress, log)
  let source: Uint8Array | undefined
  let port = Number(process.env.BERRY_SERVER_PORT ?? '17890')
  let reopen = false
  do {
    readable = false
    reopen = false
    let current: Awaited<ReturnType<typeof openAssembly>> | undefined
    const idle = new IdleReopen(() => !!current && !!host && !stopping && !reopen, () => {
      reopen = true
      const original = host!
      setImmediate(() => {
        if (!stopping && host === original) void original.server.drain().then(() => original.close()).catch(() => {})
      })
    })
    const reopenRequired = () => idle.request(current?.machine)
    await reset.complete()
    mkdirSync(workspace, { recursive: true })
    // A generation reset preserves its configured source. The distribution's
    // initialization default belongs to this host lifetime, not each reset.
    const started = log.time()
    const bytes = source ??= process.env.BERRY_MACHINE_CONFIG
      ? await buildAssembly(process.env.BERRY_MACHINE_CONFIG)
      : readFileSync(new URL('../assemblies/assistant/machine.bundle', import.meta.url))
    log.scope('assembly').emit('info', 'assembly.built', {outcome: 'completed', durationMs: log.elapsed(started), bytes: bytes.byteLength})
    progress('components')
    installed = await new HostComponents({ workspace, state, environment, ...hostConfiguration(process.env), browserEndpoint: boot.browserEndpoint,
      credentialEnvironment: boot.credentials, accountReopenRequired: reopenRequired, ...(boot.keyProtection ? {keyProtection: new DesktopKeyProtection()} : {}) }, undefined, undefined, undefined, undefined, undefined, log).open()
    progress('assembly')
    progress('history')
    const initialized = Promise.withResolvers<void>()
    void initialized.promise.catch(() => {})
    let usage: ReturnType<typeof usageResource> | undefined
    try {
      current = await openAssembly(state, bytes, installed, {}, fetch, installed.code, undefined, installed.files,
        process.env.BERRY_BUDGET_USD, log, async (machine, configuration) => {
          host = new Host(machine, {...configuration, token, clientOrigin: origin}, new SystemClock(),
            () => [...installed!.channels(machine), ...(usage ? [usage] : [])],
            () => reset.request(machine.id, machine.generation), () => reset.capture(machine), log,
            () => installed!.release(machine), initialized.promise)
          if (stopping) {void host.close(); return}
          const url = await host.listen(port)
          port = Number(new URL(url).port)
          const connection = {url, token, machineId: machine.id, pid: process.pid}
          mkdirSync(dirname(endpoint), {recursive: true, mode: 0o700})
          writeFileSync(endpoint + '.tmp', JSON.stringify(connection), {mode: 0o600})
          renameSync(endpoint + '.tmp', endpoint)
          const imports = await installed!.channels(machine).find(resource => resource.name === 'secrets')!
            .read(new AbortController().signal) as {imports: readonly unknown[]}
          readable = true
          // The working folder travels with readiness, so the shell can show it without knowing its layout.
          process.send!({type: 'ready', connection, credentialsImported: imports.imports.length === 0, workspace})
          // Component imports block this thread for hundreds of milliseconds
          // at a time. The opening client reads what is open first (about 0.4 s
          // measured); activation starts when a request needs it, or after
          // half a second.
          await Promise.race([host.server.demanded, delay(500, undefined, {ref: false})])
        })
      const {machine, assembly} = current
      machine.watch(error => {if (!error) idle.settle(machine)})
      idle.settle(machine)
      progress('restoring')
      if (!stopping && machine.available) await startAssembly(machine, assembly, Date.now(), true)
      usage = usageResource(assembly.usage)
      progress('services')
      initialized.resolve()
      if (stopping) await host!.close()
    } catch (error) {
      initialized.reject(error)
      // Reset and process shutdown cancel this same attachment. Its owner still
      // captures retained configuration and closes History before reopening.
      if (!(stopping || (reset.pending || reopen) && host?.closing)) throw error
      log.emit('info', 'host.initialization-cancelled', {reason: stopping ? 'shutdown' : reset.pending ? 'reset' : 'reopen'})
    }
    const closed: PromiseSettledResult<void>[] = await Promise.allSettled(host ? [host.closed] : [])
    try {await installed.close()} catch (reason) {closed.push({status: 'rejected', reason})}
    const failures = closed.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) {
      if (!reset.pending) throw new AggregateError(failures, 'Machine cleanup is unconfirmed')
      writeFileSync(join(directory, 'reset-cleanup.json'), JSON.stringify({at: Date.now(),
        errors: failures.map(error => error instanceof Error ? error.message : 'Resource cleanup unconfirmed')}), {mode: 0o600, flush: true})
    }
    installed = undefined
    host = undefined
  } while (!stopping && (reset.pending || reopen))
} catch (error) {
  log.emit('error', 'process.failed', logError(error))
  if (process.connected) process.send!({ type: 'failed', message: error instanceof Error ? error.message : 'Local machine failed' })
  process.exitCode = 1
} finally {
  try {
    try { await host?.close() } finally { await installed?.close() }
    try { if (JSON.parse(readFileSync(endpoint, 'utf8')).pid === process.pid) unlinkSync(endpoint) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') process.exitCode = 1 }
  } catch (error) {
    log.emit('error', 'process.cleanup-failed', logError(error)); process.exitCode = 1
  } finally {
    if (process.connected) process.disconnect()
    await logging.close()
  }
}
