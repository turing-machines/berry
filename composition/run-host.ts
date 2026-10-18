import {AssemblySource, openAssembly, startAssembly} from './assembly.ts'
import {HostComponents, type HostOptions} from './components.ts'
import {Host} from './host.ts'
import {usageResource} from './usage.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {immutable} from '../machine/memory/value.ts'
import {Logger, logError} from '../utils/log.ts'
import type {Store} from '../machine/history/store.ts'
import {IdleReopen} from './idle-reopen.ts'
import type {Reset} from './reset.ts'
import type {Machine} from '../machine/machine.ts'
import type {HostChannel} from '../server/channel.ts'
import {mkdirSync} from 'node:fs'

export type HostStart = Readonly<{
  bundle: Uint8Array | AssemblySource
  components: Omit<HostOptions, 'accountReopenRequired'>
  token: string
  port?: number
  bind?: 'loopback' | 'all-ipv4'
  clientOrigin?: string
  budgetUSD?: string
  // A machine that can be reset reopens once its reset completes.
  reset?: Reset
  // The startup phases a person waiting on this host is shown, such as the desktop shell's.
  progress?: (phase: StartupPhase) => void
  // Once the machine is readable at url, its activation waits for this. A
  // failure ends the opening after the Host has accepted the machine.
  readable?: (opened: Readonly<{host: Host; machine: Machine; url: string; channels: readonly HostChannel[]}>) => Promise<void>
}>
export type StartupPhase = 'components' | 'assembly' | 'history' | 'restoring' | 'services'
export type HostAnnouncement = Readonly<{
  url: string
  machineId: string
  phase: 'readable' | 'running'
  executionId?: string
  account?: NonNullable<HostOptions['hostedAccount']>
}>
export type HostRun = Readonly<{closed: Promise<void>; released: Promise<void>}>

// One machine activation, independent of an OS process or its signal handlers,
// for every host: the desktop shell, a served machine and the hosted pool.
// Environment differences are its options, never another activation loop.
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
        await start.reset?.complete()
        // A reset erases the workspace; every opening finds it present.
        if (components.workspace) mkdirSync(components.workspace, {recursive: true})
        phase = 'components'
        start.progress?.('components')
        installed = new HostComponents({...components, accountReopenRequired: reopenRequired}, undefined, undefined, undefined, undefined, undefined, log)
        await installed.open()
        if (stopping) break
        phase = 'assembly'
        start.progress?.('assembly'); start.progress?.('history')
        const initialized = Promise.withResolvers<void>()
        void initialized.promise.catch(() => {})
        let usage: ReturnType<typeof usageResource> | undefined, url: string | undefined, listening: Promise<void> | undefined
        try {
          storage = openStore?.()
          current = await openAssembly(storage ?? components.state, source, installed, {}, fetch, installed.code, undefined, installed.files,
            budgetUSD, log, (machine, configuration) => {
              const original = installed!, reset = start.reset
              const accepted = host = new Host(machine, {...configuration, ...server}, new SystemClock(),
                () => [...original.channels(machine), ...(usage ? [usage] : [])],
                reset ? () => reset.request(machine.id, machine.generation) : undefined, reset ? () => reset.capture(machine) : undefined,
                log, () => original.release(machine), initialized.promise, () => original.residency(machine))
              if (stopping) {void host.close(); return}
              phase = 'http'
              // Handoff ends when Host accepts the machine, before fallible IO.
              // Assembly must not reclaim its writer after a listener failure,
              // so the activation waits for readiness but never for its failure.
              listening = (serve ? serve(host) : host.listen(port)).then(async address => {
                url = address
                // Reopening initial account setup retains its selected listener.
                port = Number(new URL(url).port)
                report({url, machineId: machine.id, phase: 'readable'})
                await start.readable?.({host: accepted, machine, url, channels: original.channels(machine)})
              })
              void listening.catch(() => {})
              return start.readable ? listening.catch(() => {}) : undefined
            })
          await listening
          const {machine, assembly} = current
          machine.watch(error => {if (!error) idle.settle(machine)})
          idle.settle(machine)
          phase = 'startup'
          start.progress?.('restoring')
          const executionId = !stopping && machine.available ? await startAssembly(machine, assembly, Date.now(), true) : undefined
          usage = usageResource(assembly.usage)
          start.progress?.('services')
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
          if (!(stopping || (reopen || start.reset?.pending) && host?.closing)) throw error
          log.emit('info', 'host.initialization-cancelled', {reason: stopping ? 'shutdown' : start.reset?.pending ? 'reset' : 'reopen'})
        } finally {
          try {await cleanup()}
          catch (error) {
            // A reset proceeds over unconfirmed cleanup, which it records.
            if (stopping || !start.reset?.pending) throw error
            failures.splice(0)
            start.reset.unconfirmed(error)
          }
          current = undefined
        }
      } while ((reopen || start.reset?.pending) && !stopping)
    } catch (error) {
      log.emit('error', 'host.activation-failed', {...logError(error), phase})
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
      await cleanup()
    }
  }
}
