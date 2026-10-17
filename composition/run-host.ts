import {AssemblySource, openAssembly, startAssembly} from './assembly.ts'
import {HostComponents, type HostOptions} from './components.ts'
import {Host} from './host.ts'
import {usageResource} from './usage.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {immutable} from '../machine/memory/value.ts'
import {Logger, logError} from '../utils/log.ts'
import type {Store} from '../machine/history/store.ts'
import {IdleReopen} from './idle-reopen.ts'

export type HostStart = Readonly<{
  bundle: Uint8Array | AssemblySource
  components: Omit<HostOptions, 'accountReopenRequired'>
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
  account?: NonNullable<HostOptions['hostedAccount']>
}>
export type HostRun = Readonly<{closed: Promise<void>; released: Promise<void>}>

// One machine activation, independent of an OS process or its signal handlers.
// closed retains the activation result; released joins its original cleanup.
// Neither promise certifies an unobserved external effect or another process.
export function runHost(start: HostStart, signal: AbortSignal,
  report: (value: HostAnnouncement) => void = () => {}, log = Logger.silent(), openStore?: () => Store,
  serve?: (host: Host) => Promise<string>): HostRun {
  const release = Promise.withResolvers<void>(), failures: unknown[] = []
  const closed = activate().then(() => {
    if (failures.length) throw new AggregateError(failures, 'Host activation cleanup is unconfirmed')
  }).finally(() => {
    if (failures.length) release.reject(new AggregateError(failures, 'Host activation cleanup is unconfirmed'))
    else release.resolve()
  })
  void closed.catch(() => {}); void release.promise.catch(() => {})
  return Object.freeze({closed, released: release.promise})

  async function activate(): Promise<void> {
    const source = start.bundle instanceof AssemblySource ? start.bundle : new AssemblySource(start.bundle)
    const {codePool, keyProtection, ...settings} = start.components
    const components = Object.freeze({...immutable(settings), ...(codePool ? {codePool} : {}), ...(keyProtection ? {keyProtection} : {})})
    const server = immutable({token: start.token, ...(start.bind ? {bind: start.bind} : {}),
      ...(start.clientOrigin === undefined ? {} : {clientOrigin: start.clientOrigin})})
    const budgetUSD = start.budgetUSD
    let port = start.port ?? 0, installed: HostComponents | undefined, host: Host | undefined, storage: Store | undefined
    let phase = 'components', stopping = signal.aborted
    const cleanup = async () => {
      const original = host, attached = installed, before = failures.length
      host = undefined; installed = undefined
      try {await original?.close()} catch (error) {failures.push(error)}
      try {await attached?.close()} catch (error) {failures.push(error)}
      // Validation can reject before assembly accepts the injected Store.
      // Once Host owns it, its ordinary shutdown joins the writer instead.
      if (!original) try {await storage?.close()} catch (error) {failures.push(error)}
      storage = undefined
      // Retain operational failure without mistaking it for unknown cleanup.
      await original?.closed
      // Account discovery cannot reopen over an uncertain component release.
      if (failures.length > before) throw new AggregateError(failures.slice(before), 'Host activation cleanup is unconfirmed')
    }
    const stop = () => {
      stopping = true
      if (host) void host.close().catch(() => {})
      else void installed?.close().catch(() => {})
    }
    signal.addEventListener('abort', stop, {once: true})
    try {
      if (stopping) return
      let reopen: boolean
      do {
        reopen = false
        let current: Awaited<ReturnType<typeof openAssembly>> | undefined
        // Discovery never changes accepted executions, grants or selections;
        // what applies at the next opening waits for an idle moment.
        const idle = new IdleReopen(() => !!current && !!host && !stopping && !reopen, () => {
          reopen = true
          const original = host!
          setImmediate(() => {
            if (!stopping && host === original) void original.server.drain().then(() => original.close()).catch(() => {})
          })
        })
        const reopenRequired = () => idle.request(current?.machine)
        phase = 'components'
        installed = new HostComponents({...components,
          ...(components.hostedAccount ? {accountReopenRequired: reopenRequired} : {})}, undefined, undefined, undefined, undefined, undefined, log)
        await installed.open()
        if (stopping) break
        phase = 'assembly'
        const initialized = Promise.withResolvers<void>()
        void initialized.promise.catch(() => {})
        let usage: ReturnType<typeof usageResource> | undefined, url: string | undefined, listening: Promise<void> | undefined
        try {
          storage = openStore?.()
          current = await openAssembly(storage ?? components.state, source, installed, {}, fetch, installed.code, undefined, installed.files,
            budgetUSD, log, (machine, configuration) => {
              const original = installed!
              host = new Host(machine, {...configuration, ...server}, new SystemClock(),
                () => [...original.channels(machine), ...(usage ? [usage] : [])],
                undefined, undefined, log, () => original.release(machine), initialized.promise, () => original.residency(machine))
              if (stopping) {void host.close(); return}
              phase = 'http'
              // Handoff ends when Host accepts the machine, before fallible IO.
              // Assembly must not reclaim its writer after a listener failure.
              listening = (serve ? serve(host) : host.listen(port)).then(address => {
                url = address
                // Reopening initial account setup retains its selected listener.
                port = Number(new URL(url).port)
                report({url, machineId: machine.id, phase: 'readable'})
              })
              void listening.catch(() => {})
            })
          await listening
          const {machine, assembly} = current
          machine.watch(error => {if (!error) idle.settle(machine)})
          idle.settle(machine)
          phase = 'startup'
          const executionId = !stopping && machine.available ? await startAssembly(machine, assembly, Date.now()) : undefined
          usage = usageResource(assembly.usage)
          initialized.resolve()
          phase = 'running'
          if (!stopping) {
            const account = installed.hostedAccount(machine)
            report({url: url!, machineId: machine.id, phase: 'running', ...(account ? {account} : {}),
              ...(executionId === undefined ? {} : {executionId})})
          }
          if (stopping) await host!.close()
          await host!.closed
        } catch (error) {
          initialized.reject(error)
          // Before handoff only assembly/storage owns the failed acquisition.
          // A generic rejection is not its positive writer-release receipt.
          if (!host) failures.push(error)
          if (!(stopping || reopen && host?.closing)) throw error
          log.emit('info', 'host.initialization-cancelled', {reason: stopping ? 'shutdown' : 'reopen'})
        } finally {
          await cleanup()
          current = undefined
        }
      } while (reopen && !stopping)
    } catch (error) {
      log.emit('error', 'host.activation-failed', {...logError(error), phase})
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
      await cleanup()
    }
  }
}
