import {randomBytes} from 'node:crypto'
import {applicationSocket} from './application-socket.ts'
import {fork} from 'node:child_process'
import {mkdir, lstat, rm, readdir} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Content} from '../../runtime/memory/content.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import {SystemClock} from '../clock/system.ts'
import type {Environment, OwnedLaunch, ProcessHandle} from '../process/contract.ts'
import {Refusal} from '../refusal.ts'
import {modulePreloads} from '../../utils/node-arguments.ts'
import {processBoot, type ProcessBoot} from './boot.ts'
import {accountVariables, systemEnvironment} from '../secrets/environment.ts'
import {errorText} from '../../utils/error.ts'
import {Logger, logError} from '../../utils/log.ts'
import {OwnerUnavailable, ProcessAbsent, ownerAllowance, ownerDirectory, ownerRecords, ownerOutput, ownerWrite, ownerRead, ownerIdentity, ownerPlacement, ownerTermination, ownerGone, ownerFinished, ownerReleased, OwnerJournal, type OwnerIdentity, type OwnerStart, type OwnerConfiguration} from './owner.ts'
import {OwnerAdmission} from './owner-admission.ts'
import {OwnedProcess} from './owned-process.ts'

// OS ownership is outside the backend process. The private bearer identity
// authenticates the original owner; retained PIDs are never execution authority.
// Journals contain observations, not credentials, argv, or runtime execution.
export class ProcessOwners {
  static readonly maxCommands = 8
  static readonly #retention = 128
  // Native process custody is identified by its selected package, profile,
  // sandbox and roots. PATH and the login shell may change between openings.
  static identity(pkg: string, secrets?: string, sandbox?: string, directory?: string, workspace?: string): string {
    return new Content({component: pkg, secrets: secrets ?? null, sandbox: sandbox ?? null, owners: directory ? resolve(directory) : null, workspace: workspace ?? null}, Number.MAX_SAFE_INTEGER).ref
  }
  static bindingVersion(identity: string): string {
    return new Content({implementation: 'computer-v1', resource: identity}, Number.MAX_SAFE_INTEGER).ref
  }
  readonly #directory: string
  readonly #configuration: Omit<OwnerConfiguration, 'sandbox'>
  readonly #clock: Clock
  readonly #log: Logger
  readonly #finishedCache = new Map<string, {directory: string; identity: OwnerIdentity; time: number; dev: number; ino: number}>()
  #boot: Promise<ProcessBoot | undefined> | undefined
  #standby: {child: ReturnType<typeof fork>; listening: boolean; diagnostics: string; closed: boolean; onListening: (() => void) | undefined; idle: NodeJS.Timeout} | undefined
  #closed = false
  constructor(directory: string, configuration: Omit<OwnerConfiguration, 'sandbox'>, clock: Clock, log = Logger.silent()) {
    this.#directory = directory; this.#configuration = configuration; this.#clock = clock
    this.#log = log.scope('computer-owner')
  }
  close(): void {
    this.#closed = true
    const standby = this.#standby
    this.#standby = undefined
    if (standby && !standby.closed) {
      standby.child.stderr?.destroy()
      if (standby.child.connected) standby.child.disconnect()
      standby.child.kill()
    }
  }
  #spawnStandby(environment: Readonly<Record<string, string>>) {
    const worker = import.meta.url.endsWith('.ts') ? new URL('./owner-worker.ts', import.meta.url) : new URL('./owner-worker.js', import.meta.url)
    const child = fork(fileURLToPath(worker), [],
      {env: environment, execArgv: modulePreloads(process.execArgv), detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
    // This process alone ends an idle standby, on the same event loop that
    // claims one. A standby that timed itself out could exit while a claim's
    // start message was on its way: the command was then reported as possibly
    // run although no subject existed.
    const idle = setTimeout(() => {
      slot.closed = true
      if (this.#standby === slot) this.#standby = undefined
      if (child.connected) child.disconnect()
    }, 30000)
    idle.unref()
    const slot = {child, listening: false, diagnostics: '', closed: false, onListening: undefined as (() => void) | undefined, idle}
    child.stderr!.setEncoding('utf8').on('data', (text: string) => {if (!slot.listening) slot.diagnostics = (slot.diagnostics + text).slice(-8192)})
    const onMessage = (value: unknown) => {
      if (value && typeof value === 'object' && 'listening' in value && value.listening === true) {
        slot.listening = true
        child.off('message', onMessage)
        slot.onListening?.()
      }
    }
    child.on('message', onMessage)
    child.once('close', () => {clearTimeout(idle); slot.closed = true; if (this.#standby === slot) this.#standby = undefined})
    child.unref()
    return slot
  }
  #currentBoot() {return this.#boot ??= processBoot(this.#configuration.environment)}

  // Positive evidence that the original process has ended, or undefined when
  // it may live. A missing journal must not prevent authenticating a surviving
  // owner: the launch identity, written before fork, carries the boot. No exit
  // status, cleanup result or success of earlier effects is inferred.
  async termination(id: string) {
    const directory = await this.#path(id)
    const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
    if (identity.version !== this.#configuration.version) throw new OwnerUnavailable('Retained process owner binding changed')
    return ownerTermination(directory, identity, await this.#currentBoot(), this.#clock, 'stop')
  }
  // Reset can stop original owners that survived a previous backend. It has no
  // launch authority. Validate the entire inventory before contacting any owner,
  // authenticate its original endpoint, then require durable terminal evidence.
  static async erase(directory: string): Promise<void> {
    try {await ownerDirectory(directory)} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
    const boot = processBoot(systemEnvironment()), clock = new SystemClock()
    const inspect = async (directory: string) => {
      const {identity, journal} = await ownerRecords(directory)
      return {directory, identity, finished: ownerFinished(journal) || !!await ownerTermination(directory, identity, await boot, clock, 'observe')}
    }
    const records = []
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      if (entry.name === OwnerAdmission.inventory && entry.isFile()) continue
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) throw new OwnerUnavailable('Unknown retained process owner entry')
      records.push(await inspect(join(directory, entry.name)))
    }
    // Bounded parallel cleanup avoids paying one complete stop deadline for
    // every independent owner. Join all accepted stops even when one refuses.
    for (let offset = 0; offset < records.length; offset += 8) {
      const results = await Promise.allSettled(records.slice(offset, offset + 8).map(async record => {
        if (!record.finished) {
          const process = new OwnedProcess(record.directory, record.identity, boot, clock)
          const deadline = setTimeout(() => {void process.release()}, ownerAllowance)
          try {await process.ready; await process.stop(); await process.done}
          catch (cause) {
            if (process.cleanupFailure || process.status.state !== 'exited')
              throw new OwnerUnavailable('Reset cannot erase an unconfirmed process owner; original termination could not be confirmed', {cause})
          }
          finally {clearTimeout(deadline); await process.release()}
        }
        const current = await inspect(record.directory)
        if (!current.finished || new Content(current.identity, Number.MAX_SAFE_INTEGER).ref !== new Content(record.identity, Number.MAX_SAFE_INTEGER).ref)
          throw new OwnerUnavailable('Reset cannot erase an unconfirmed process owner')
        try {await ownerReleased(current.identity, clock, undefined, await boot)}
        catch (cause) {throw new OwnerUnavailable('Reset cannot erase an unconfirmed process owner; its journal writer has not released the file', {cause})}
      }))
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
      if (failures.length === 1) throw failures[0]
      if (failures.length) throw new AggregateError(failures, 'Process owner cleanup failed')
    }
    await rm(directory, {recursive: true})
  }
  async start(id: string, launch: OwnedLaunch, added: Environment, redactions: readonly string[], signal?: AbortSignal, cleanup?: string, sandbox?: OwnerConfiguration['sandbox']): Promise<ProcessHandle> {
    const log = this.#log.with({targetId: new Content(id, Number.MAX_SAFE_INTEGER).ref}), started = log.time()
    const role = launch.role ?? 'command'
    if (role !== 'command' && role !== 'service') throw new Refusal('Unknown process owner role')
    this.#finishedCache.delete(new Content(id, Number.MAX_SAFE_INTEGER).ref.slice(7))
    await mkdir(this.#directory, {recursive: true, mode: 0o700})
    await ownerDirectory(this.#directory)
    // Publish the per-launch reservation before another supplier can count owners.
    // The worker bootstrap (including all external effects) runs outside this lock.
    const {directory, admission} = await OwnerAdmission.reserve(this.#directory, this.#clock, async () => {
      await this.#prune(id, role, signal, sandbox)
      const directory = await this.#path(id, true)
      return {directory, admission: await OwnerAdmission.open(directory)}
    }, signal)
    try {
      try {
        const {identity, journal} = await ownerRecords(directory, 'start')
        if (!ownerFinished(journal))
          throw new OwnerUnavailable('Previous process termination is unconfirmed; no replacement was launched')
        await ownerReleased(identity, this.#clock, signal)
      } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        // Only an empty reserved slot is fresh. Unknown evidence cannot admit
        // another process or be overwritten by a new identity.
        if ((await readdir(directory)).some(name => name !== 'starting')) throw new OwnerUnavailable('Previous process owner has incomplete evidence')
      }
      signal?.throwIfAborted()
      const boot = sandbox ? undefined : await this.#currentBoot()
      signal?.throwIfAborted()
      if (launch.application !== undefined && launch.application !== true) throw new Refusal('Invalid application request')
      const application = launch.application && randomBytes(16).toString('hex')
      if (application) {
        if (sandbox) throw new Refusal('This Computer has no application forwarding capability')
        added = [...added, {name: 'BERRY_APPLICATION_SOCKET', value: applicationSocket(application)}]
      }
      const identity: OwnerIdentity = {role, token: admission.token, version: this.#configuration.version,
        context: {cwd: launch.cwd, ...(application && {application}), deadline: launch.timeout === null ? null : this.#clock.now() + launch.timeout}, ...(boot ? {boot} : {})}
      const monotonicStart = process.hrtime.bigint().toString()
      await ownerWrite(join(directory, 'owner.json'), identity)
      // Launch inputs and admitted credentials cross the private IPC channel. The
      // subject environment is never placed in argv or a persistent journal.
      // A sandbox UID need not have a passwd entry. Keep its explicit OS profile
      // for the owner too; admitted subject credentials still travel only by IPC.
      const environment = systemEnvironment(process.env, accountVariables)
      log.emit('debug', 'owner.admission', {outcome: 'completed', durationMs: log.elapsed(started)})
      // The owner resolves modules as this process does: its module preloads
      // come along, its V8 and inspector flags and its environment do not.
      // Reuse a pre-warmed unprivileged standby worker when ready so each
      // command keeps its own OS owner process without paying ESM startup twice.
      let opening = log.time()
      const warm = this.#standby
      let claimed
      if (warm && !warm.closed && warm.child.connected) {
        this.#standby = undefined
        claimed = warm
        if (!this.#closed && role === 'command') this.#standby = this.#spawnStandby(environment)
      } else {
        claimed = this.#spawnStandby(environment)
      }
      clearTimeout(claimed.idle)
      const child = claimed.child
      child.ref()
      let dispatched = false, exited = false
      const startup = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new OwnerUnavailable('Process owner start acknowledgement was lost; inspect the retained service')), 30000)
        const failed = (message: string, cause?: unknown) => {clearTimeout(timer); reject(new OwnerUnavailable(message, {cause}))}
        const dispatch = () => {
          if (dispatched) return
          log.emit('debug', 'owner.bootstrap', {outcome: 'completed', durationMs: log.elapsed(opening)})
          opening = log.time()
          dispatched = true
          child.send({directory, configuration: {...this.#configuration, ...(sandbox ? {sandbox} : {})}, launch, monotonicStart, added, redactions, ...(cleanup ? {cleanup} : {})} satisfies OwnerStart,
            error => {if (error) failed('Process owner startup could not be sent', error)})
        }
        child.on('message', value => {
          if (value && typeof value === 'object' && 'listening' in value && value.listening === true) {dispatch(); return}
          clearTimeout(timer)
          if (value && typeof value === 'object' && 'ready' in value && value.ready === true) resolve()
          else if (value && typeof value === 'object' && 'refused' in value && value.refused === true && 'error' in value && typeof value.error === 'string')
            reject(new Refusal(value.error))
          else failed('Process owner could not confirm startup', value && typeof value === 'object' && 'error' in value && typeof value.error === 'string'
            ? new Error(value.error) : new Error('Owner returned no startup failure detail'))
        })
        child.once('error', error => failed('Process owner transport failed', error))
        child.once('close', (code, signal) => {
          exited = true
          failed(`Process owner exited before acknowledging startup (code ${code}, signal ${signal})`, claimed.diagnostics ? new Error(claimed.diagnostics) : undefined)
        })
        if (claimed.listening) dispatch()
        else claimed.onListening = dispatch
      })
      try {
        await startup
        log.emit('debug', 'owner.ready', {outcome: 'completed', durationMs: log.elapsed(opening)})
        if (!this.#closed && role === 'command' && !this.#standby) this.#standby = this.#spawnStandby(environment)
      }
      catch (error) {
        log.emit('warn', dispatched ? 'owner.ready' : 'owner.bootstrap', {outcome: 'failed', durationMs: log.elapsed(opening), ...logError(error)})
        if (!dispatched && (exited || child.pid === undefined)) {
          // Positive pre-dispatch evidence, not an absent journal, proves no
          // subject ran. Record it through the ordinary owner journal so every
          // observer can reconcile the same failure after this caller exits.
          const journal = await OwnerJournal.create(directory, identity)
          try {journal.write({token: identity.token, version: identity.version, finished: true, offset: 0, failure: errorText(error),
            observation: {stdout: '', stderr: '', cursor: 0, more: false, state: 'exited', exitCode: child.exitCode, signal: child.signalCode,
              timedOut: false, truncated: false}})}
          finally {journal.close()}
        }
        throw error
      }
      finally {child.stderr!.destroy(); if (child.connected) child.disconnect(); child.unref()}
      const handle = await this.attach(id)
      log.emit('debug', 'owner.start', {outcome: 'completed', durationMs: log.elapsed(started)})
      return handle
    } finally {await admission.close()}
  }
  async attach(id: string, matchesVersion?: (version: string) => boolean): Promise<ProcessHandle> {
    let directory: string
    let identity: OwnerIdentity
    try {
      directory = await this.#path(id)
      identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
    }
    catch (error) {
      // Retention can remove a completed owner. Absence says nothing about its exit.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ProcessAbsent('No retained process owner for this id')
      throw new OwnerUnavailable('No retained process owner identity; the command was not relaunched', {cause: error})
    }
    if (matchesVersion ? !matchesVersion(identity.version) : identity.version !== this.#configuration.version)
      throw new OwnerUnavailable('Retained process owner binding changed')
    const handle = new OwnedProcess(directory, identity, this.#currentBoot(), this.#clock, this.#log.with({targetId: new Content(id, Number.MAX_SAFE_INTEGER).ref}))
    await handle.ready
    return handle
  }
  async inspect(id: string) {
    const directory = await this.#path(id)
    const {identity, journal} = await ownerRecords(directory)
    if (identity.version !== this.#configuration.version) throw new OwnerUnavailable('Retained journal identity mismatch')
    return {...journal, observation: await ownerOutput(directory, identity, this.#currentBoot(), journal.offset, journal.finished)}
  }
  async #scan(collectCompleted: boolean, signal?: AbortSignal) {
    const active = new Map<string, OwnerIdentity['role'] | 'unknown'>()
    const completed: {name: string; directory: string; identity: OwnerIdentity; time: number}[] = []
    const raw = await readdir(this.#directory, {withFileTypes: true}).catch(error => {if (error.code === 'ENOENT') return []; throw error})
    const batchSize = 16
    const candidates: (() => Promise<void>)[] = []
    const hexDirs: string[] = []
    const present = new Set<string>()
    const inspect = async (entry: typeof raw[number]) => {
      if (entry.name === OwnerAdmission.inventory && entry.isFile()) return
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) {active.set(entry.name, 'unknown'); return}
      hexDirs.push(entry.name)
      present.add(entry.name)
      const directory = join(this.#directory, entry.name)
      const ownerPath = join(directory, 'owner.json')
      const cached = this.#finishedCache.get(entry.name)
      if (cached) {
        try {
          const info = await lstat(ownerPath)
          if (info.isFile() && !info.isSymbolicLink() && info.dev === cached.dev && info.ino === cached.ino && info.mtimeMs === cached.time) {
            if (collectCompleted) completed.push({name: entry.name, directory: cached.directory, identity: cached.identity, time: cached.time})
            return
          }
        } catch {}
        this.#finishedCache.delete(entry.name)
      }
      let kind: OwnerIdentity['role'] | 'unknown' = 'unknown'
      try {
        await ownerDirectory(directory)
        const identity = ownerIdentity(await ownerRead(ownerPath))
        const current = await this.#currentBoot()
        const remember = async () => {
          const info = await lstat(ownerPath)
          if (info.isFile() && !info.isSymbolicLink()) {
            this.#finishedCache.set(entry.name, {directory, identity, time: info.mtimeMs, dev: info.dev, ino: info.ino})
          }
          if (collectCompleted) completed.push({name: entry.name, directory, identity, time: info.mtimeMs})
        }
        if (ownerPlacement(identity, current).termination) return await remember()
        const journal = await OwnerJournal.readState(directory, identity, 'inventory')
        kind = identity.role
        if (ownerFinished(journal)) return await remember()
        if (identity.version === this.#configuration.version && identity.boot && identity.port
          && journal.subject && !journal.finished && !journal.cleanupFailure) {
          candidates.push(async () => {
            if (!await ownerTermination(directory, identity, current, this.#clock, 'observe', signal)) return
            await remember()
            active.delete(entry.name)
            this.#log.emit('debug', 'owner.observation', {targetId: 'sha256:' + entry.name, outcome: 'exited', reason: 'orphan-ended'})
          })
        }
      } catch {}
      active.set(entry.name, kind)
    }
    // Bound concurrent directory reads so admission inspects all entries once
    // without sequential I/O stalls or file-descriptor bursts.
    for (let i = 0; i < raw.length; i += batchSize) await Promise.all(raw.slice(i, i + batchSize).map(inspect))
    // Healthy owners need no listener probes on the ordinary launch path.
    // Reconcile stale observations before refusing capacity or reporting inventory.
    if (!collectCompleted || active.size >= ProcessOwners.maxCommands || hexDirs.length >= ProcessOwners.#retention) {
      for (let i = 0; i < candidates.length; i += batchSize) {
        await Promise.allSettled(candidates.slice(i, i + batchSize).map(check => check()))
        signal?.throwIfAborted()
      }
    }
    for (const key of this.#finishedCache.keys()) if (!present.has(key)) this.#finishedCache.delete(key)
    return {active, completed, hexDirs}
  }
  async active(): Promise<ReadonlyMap<string, OwnerIdentity['role'] | 'unknown'>> {
    return (await this.#scan(false)).active
  }
  async #prune(id: string, role: OwnerIdentity['role'], signal?: AbortSignal, sandbox?: OwnerConfiguration['sandbox']) {
    const isolated = !!sandbox || this.#configuration.guest
    const targetName = new Content(id, Number.MAX_SAFE_INTEGER).ref.slice(7)
    const {active, completed, hexDirs} = await this.#scan(true, signal)
    if (!isolated && role === 'command' && [...active.values()].filter(kind => kind !== 'service').length >= ProcessOwners.maxCommands)
      throw new Refusal('Process capacity is occupied; observe or stop the original processes before starting another')
    if (hexDirs.length < ProcessOwners.#retention || hexDirs.includes(targetName)) return
    completed.sort((a, b) => a.time - b.time)
    const boot = await this.#currentBoot()
    // Prune down to a low watermark (96) in bounded parallel batches so
    // consecutive launches neither thrash at 128 nor stall sequentially on
    // owner-release checks.
    let count = hexDirs.length
    for (let i = 0; i < completed.length && count > 96; i += 8) {
      const batch = completed.slice(i, i + Math.min(8, count - 96))
      const results = await Promise.allSettled(batch.map(async entry => {
        let admission: OwnerAdmission
        try {admission = await OwnerAdmission.open(entry.directory)} catch {return false}
        try {
          if (new Content(ownerIdentity(await ownerRead(join(entry.directory, 'owner.json'))), Number.MAX_SAFE_INTEGER).ref !== new Content(entry.identity, Number.MAX_SAFE_INTEGER).ref) return false
          if (entry.identity.port !== undefined && !await ownerGone(entry.identity, this.#clock, boot, signal)) return false
          await rm(entry.directory, {recursive: true, force: true})
          this.#finishedCache.delete(entry.name)
          return true
        } finally {await admission.close()}
      }))
      for (const result of results) {
        if (result.status === 'fulfilled' && result.value) count--
      }
      signal?.throwIfAborted()
    }
    if (!isolated && count >= ProcessOwners.#retention) throw new Refusal('Retained process owner capacity reached; resolve existing unconfirmed processes before launching more')
  }
  async #path(id: string, create = false) {
    const directory = join(this.#directory, new Content(id, Number.MAX_SAFE_INTEGER).ref.slice(7))
    if (create) await mkdir(directory, {recursive: true, mode: 0o700})
    await ownerDirectory(directory)
    return directory
  }
}
