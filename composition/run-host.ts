import {openAssembly, startAssembly} from './assembly.ts'
import {HostComponents, type HostOptions} from './components.ts'
import {Host} from './host.ts'
import {usageResource} from './usage.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {immutable} from '../machine/memory/value.ts'
import {Logger, logError} from '../utils/log.ts'

export type HostStart = Readonly<{
  bundle: Uint8Array
  components: Omit<HostOptions, 'accountModelsAvailable'>
  token: string
  port?: number
  bind?: 'loopback' | 'all-ipv4'
  clientOrigin?: string
  budgetUSD?: string
}>
export type HostAnnouncement = Readonly<{
  url: string
  machineId: string
  phase: 'readable' | 'running'
  executionId?: string
}>

// One machine activation, independent of an OS process or its signal handlers.
// Completion joins its original Host, Components and persistent writer. A caller
// may run peers concurrently, but cannot release storage by abandoning this wait.
export async function runHost(start: HostStart, signal: AbortSignal,
  report: (value: HostAnnouncement) => void = () => {}, log = Logger.silent()): Promise<void> {
  const bytes = new Uint8Array(start.bundle)
  const {codePool, keyProtection, ...settings} = start.components
  const components = Object.freeze({...immutable(settings), ...(codePool ? {codePool} : {}), ...(keyProtection ? {keyProtection} : {})})
  const server = immutable({token: start.token, ...(start.bind ? {bind: start.bind} : {}),
    ...(start.clientOrigin === undefined ? {} : {clientOrigin: start.clientOrigin})})
  const budgetUSD = start.budgetUSD
  let port = start.port ?? 0, installed: HostComponents | undefined, host: Host | undefined
  let phase = 'components', stopping = signal.aborted
  const stop = () => {
    stopping = true
    if (host) void host.close()
    else void installed?.close()
  }
  signal.addEventListener('abort', stop, {once: true})
  try {
    if (stopping) return
    let reopen: boolean
    do {
      reopen = false
      let current: Awaited<ReturnType<typeof openAssembly>> | undefined
      const modelsAvailable = () => {
        // Complete only the existing, unstarted initial account configuration.
        // Discovery never changes accepted executions, grants or selections.
        if (!current || !host || stopping || reopen || current.machine.executions.length) return
        reopen = true
        const original = host
        setImmediate(() => {if (!stopping && host === original) void original.close()})
      }
      phase = 'components'
      installed = new HostComponents({...components,
        ...(components.hostedAccount ? {accountModelsAvailable: modelsAvailable} : {})}, undefined, undefined, undefined, undefined, undefined, log)
      await installed.open()
      if (stopping) break
      phase = 'assembly'
      const initialized = Promise.withResolvers<void>()
      void initialized.promise.catch(() => {})
      let usage: ReturnType<typeof usageResource> | undefined, url: string | undefined
      try {
        current = await openAssembly(components.state, bytes, installed, {}, fetch, installed.code, undefined, installed.files,
          budgetUSD, log, async (machine, configuration) => {
            const original = installed!
            host = new Host(machine, {...configuration, ...server}, new SystemClock(),
              () => [...original.channels(machine), ...(usage ? [usage] : [])],
              undefined, undefined, log, () => original.release(machine), initialized.promise)
            if (stopping) {void host.close(); return}
            phase = 'http'
            url = await host.listen(port)
            // Reopening initial account setup retains its selected listener.
            // A peer's listener or process-wide configuration cannot replace it.
            port = Number(new URL(url).port)
            report({url, machineId: machine.id, phase: 'readable'})
          })
        const {machine, assembly} = current
        phase = 'startup'
        const executionId = !stopping && machine.available ? await startAssembly(machine, assembly, Date.now()) : undefined
        usage = usageResource(assembly.usage)
        initialized.resolve()
        phase = 'running'
        if (!stopping) report({url: url!, machineId: machine.id, phase: 'running',
          ...(executionId === undefined ? {} : {executionId})})
        if (stopping) await host!.close()
        await host!.closed
      } catch (error) {
        initialized.reject(error)
        if (!(stopping || reopen && host?.closing)) throw error
        log.emit('info', 'host.initialization-cancelled', {reason: stopping ? 'shutdown' : 'reopen'})
      } finally {
        try {await host?.close(); await host?.closed} finally {await installed.close()}
        host = undefined; installed = undefined; current = undefined
      }
    } while (reopen && !stopping)
  } catch (error) {
    log.emit('error', 'host.activation-failed', {...logError(error), phase})
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    try {await host?.close(); await host?.closed} finally {await installed?.close()}
  }
}
