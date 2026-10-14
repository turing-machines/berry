import {credentialEnvironment} from './credential-environment.ts'
import { buildAssembly, openAssembly, startAssembly } from './assembly.ts'
import { HostComponents } from './components.ts'
import { Host } from './host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import {usageResource} from './usage.ts'
import {hostConfiguration} from './host-configuration.ts'
import {readHostedAccount} from '@berry/cloud-client/machines'
import {NodeLogging} from '../adapters/log/node.ts'
import {logError} from '../utils/log.ts'

const args = process.argv.slice(2)
const bundleIndex = args.indexOf('--bundle')
const bundlePath = bundleIndex < 0 ? undefined : args.splice(bundleIndex, 2)[1]
const [state, sourceOrWorkspace, explicitWorkspace, ...extra] = args
const declaration = bundleIndex < 0 ? sourceOrWorkspace : undefined
const workspace = bundleIndex < 0 ? explicitWorkspace : sourceOrWorkspace
let installed: HostComponents | undefined
let host: Host | undefined
let phase = 'configuration'
const logging = new NodeLogging({service: 'machine', ...(process.env.BERRY_LOG ? {level: process.env.BERRY_LOG} : {}),
  ...(process.env.BERRY_ARTIFACT_ID ? {artifactId: process.env.BERRY_ARTIFACT_ID} : {}),
  ...(process.env.BERRY_LOG_FILE ? {file: process.env.BERRY_LOG_FILE} : {})})
const log = logging.log
try {
  if (!state || extra.length || bundleIndex >= 0 && (!bundlePath || explicitWorkspace)
    || args.some(value => value.startsWith('--'))) throw new Error('Usage: npm start -- <state-file> [assembly.yaml] [workspace] | <state-file> --bundle <bundle> [workspace]')
  const token = process.env.BERRY_SERVER_TOKEN
  if (!token) throw new Error('BERRY_SERVER_TOKEN is required')
  const port = Number(process.env.BERRY_SERVER_PORT ?? '8080')
  const bind = process.env.BERRY_SERVER_BIND ?? 'loopback'
  if (bind !== 'loopback' && bind !== 'all-ipv4') throw new Error('BERRY_SERVER_BIND must be loopback or all-ipv4')
  const accountPath = process.env.BERRY_HOSTED_ACCOUNT
  const accountBytes = accountPath === undefined ? undefined : readFileSync(accountPath)
  if (accountBytes && accountBytes.length > 4096) throw new Error('Hosted account projection exceeds 4096 bytes')
  const account = accountBytes ? readHostedAccount(JSON.parse(accountBytes.toString('utf8'))) : undefined
  const bytes = bundlePath ? readFileSync(bundlePath)
    : await buildAssembly(declaration ?? fileURLToPath(new URL('../assemblies/assistant/machine.yaml', import.meta.url)))
  let stopping = false
  const stop = () => {
    stopping = true; log.emit('info', 'process.stop-requested')
    if (host) void host.close()
    else void installed?.close()
  }
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try {
    let reopen: boolean
    do {
      reopen = false
      let current: Awaited<ReturnType<typeof openAssembly>> | undefined
      const modelsAvailable = () => {
        // Finish only an unstarted, already-authorized initial configuration.
        // Existing executions, retained ceilings and component choices are never
        // changed by catalog discovery or by opening another browser window.
        if (!current || !host || stopping || reopen || current.machine.executions.length) return
        reopen = true
        const original = host
        setImmediate(() => {if (!stopping && host === original) void original.close()})
      }
      phase = 'components'
      installed = await new HostComponents({ workspace: workspace ?? process.cwd(), state, ...hostConfiguration(process.env),
        ...(account ? {hostedAccount: account, accountModelsAvailable: modelsAvailable} : {}),
        credentialEnvironment: credentialEnvironment(process.env),
        environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8',
          LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8',
          ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])) } }, undefined, undefined, undefined, undefined, undefined, log).open()
      phase = 'assembly'
      const initialized = Promise.withResolvers<void>()
      void initialized.promise.catch(() => {})
      let usage: ReturnType<typeof usageResource> | undefined
      let url: string | undefined
      try {
        current = await openAssembly(state, bytes, installed, {}, fetch, installed.code, undefined, installed.files,
          process.env.BERRY_BUDGET_USD, log, async (machine, configuration) => {
            host = new Host(machine, {...configuration, token, bind,
              ...(process.env.BERRY_CLIENT_ORIGIN === undefined ? {} : {clientOrigin: process.env.BERRY_CLIENT_ORIGIN})},
            new SystemClock(), () => [...installed!.channels(machine), ...(usage ? [usage] : [])],
            undefined, undefined, log, () => installed!.release(machine), initialized.promise)
            if (stopping) {void host.close(); return}
            phase = 'http'
            url = await host.listen(port)
            console.log(JSON.stringify({url, machineId: machine.id, phase: 'readable'}))
          })
        const {machine, assembly} = current
        phase = 'startup'
        const executionId = !stopping && machine.available ? await startAssembly(machine, assembly, Date.now()) : undefined
        usage = usageResource(assembly.usage)
        initialized.resolve()
        phase = 'running'
        if (!stopping) console.log(JSON.stringify({url, machineId: machine.id, phase,
          ...(executionId === undefined ? {} : {executionId})}))
        if (stopping) await host!.close()
        await host!.closed
      } catch (error) {
        initialized.reject(error)
        if (!(stopping || reopen && host?.closing)) throw error
        log.emit('info', 'host.initialization-cancelled', {reason: stopping ? 'shutdown' : 'reopen'})
      } finally {
        try {await host?.close()} finally {await installed.close()}
        host = undefined; installed = undefined; current = undefined
      }
    } while (reopen && !stopping)
  } finally {
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop)
  }
} catch (error) {
  log.emit('error', 'process.failed', {...logError(error), phase})
  process.exitCode = 1
} finally {
  try {
    try { await host?.close() }
    finally { await installed?.close() }
  } catch (error) {
    log.emit('error', 'process.cleanup-failed', logError(error))
    process.exitCode = 1
  }
  await logging.close()
}
