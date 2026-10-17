import {fork} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdir, lstat, readFile, writeFile, rename, rm, readdir, open} from 'node:fs/promises'
import {constants} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {address} from '../../machine/memory/value.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {SandboxConfiguration} from '../sandbox/contract.ts'
import type {Launch, ProcessHandle, ProcessObservation} from '../../machine/computer.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {modulePreloads} from '../../utils/node-arguments.ts'
import {processBoot, readProcessBoot, type ProcessBoot} from './boot.ts'
import {readSubjectIdentity, terminateSubject, type SubjectIdentity} from './process-identity.ts'
import {ProcessAbsent} from './contract.ts'

export type OwnerConfiguration = {version: string; component: string; directory: string; workspace?: string; environment: Readonly<Record<string, string>>; secretNamespace?: string;
  sandbox?: {component: string; configuration: SandboxConfiguration; workspace: string; environment: Readonly<Record<string, string>>; endpoint: string}}
export type OwnerStart = {configuration: OwnerConfiguration; launch: Launch; added: Environment; redactions: readonly string[]; cleanup?: string}
export type OwnerIdentity = {token: string; version: string; port?: number; context: {cwd: string; deadline: number | null}; boot?: ProcessBoot}
export type OwnerJournal = {token: string; version: string; observation: ProcessObservation; offset: number;
  pages: {after: number; value: ProcessObservation}[]; finished: boolean; subject?: SubjectIdentity; failure?: string; cleanupFailure?: string}
export class OwnerUnavailable extends Error {}

export async function ownerRead<T>(path: string): Promise<T> {
  // The owner publishes by atomic replacement. O_NOFOLLOW binds this read to
  // one regular file, even if a newer journal replaces its name. Comparing that
  // descriptor to an earlier lstat causes starvation under continuous output.
  // Hosts without O_NOFOLLOW still require the inspected identity and bounded
  // reopening. Token/version and completion are checked by the record owner.
  for (let attempt = 0; ; attempt++) {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw new Error('Invalid process owner record')
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const opened = await file.stat()
      if (!opened.isFile() || opened.size > 8 * 1024 * 1024)
        throw new Error('Invalid process owner record')
      if (!constants.O_NOFOLLOW && (opened.dev !== info.dev || opened.ino !== info.ino)) {
        if (attempt < 7) continue
        throw new Error('Process owner record changed while opening')
      }
      const bytes = Buffer.alloc(opened.size + 1)
      let size = 0
      while (size < bytes.length) {
        const part = await file.read(bytes, size, bytes.length - size, size)
        if (!part.bytesRead) break
        size += part.bytesRead
      }
      if (size !== opened.size) throw new Error('Process owner record changed while reading')
      return JSON.parse(bytes.subarray(0, size).toString('utf8')) as T
    } finally {await file.close()}
  }
}

export function ownerIdentity(value: unknown): OwnerIdentity {
  if (!isObject(value) || !hasKeys(value, ['token', 'version', 'context'], ['port', 'boot'])
    || typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)
    || typeof value.version !== 'string' || !value.version || !isObject(value.context)
    || !hasKeys(value.context, ['cwd', 'deadline']) || typeof value.context.cwd !== 'string'
    || !value.context.cwd || value.context.deadline !== null && (!Number.isSafeInteger(value.context.deadline) || Number(value.context.deadline) < 0)
    || value.port !== undefined && (!Number.isInteger(value.port) || Number(value.port) < 1 || Number(value.port) > 65535))
    throw new OwnerUnavailable('Invalid retained process owner identity')
  if (value.boot !== undefined) readProcessBoot(value.boot)
  return value as OwnerIdentity
}
function ownerObservation(value: unknown): value is ProcessObservation {
  if (!isObject(value) || !hasKeys(value, ['stdout', 'stderr', 'cursor', 'more', 'state', 'exitCode', 'signal', 'timedOut', 'truncated'], ['screen', 'reason', 'diagnostics', 'output'])
    || typeof value.stdout !== 'string' || typeof value.stderr !== 'string' || value.output!==undefined && typeof value.output!=='string' || !Number.isSafeInteger(value.cursor) || Number(value.cursor) < 0
    || typeof value.more !== 'boolean' || !['starting', 'running', 'exited', 'unknown'].includes(String(value.state))
    || value.exitCode !== null && !Number.isInteger(value.exitCode)
    || value.signal !== null && typeof value.signal !== 'string' && !Number.isInteger(value.signal)
    || typeof value.timedOut !== 'boolean' || typeof value.truncated !== 'boolean'
    || value.reason !== undefined && typeof value.reason !== 'string' || value.diagnostics !== undefined && typeof value.diagnostics !== 'string') return false
  if (value.screen !== undefined) {
    const screen = value.screen
    if (!isObject(screen) || !hasKeys(screen, ['cols', 'rows', 'x', 'y', 'lines', 'ansi'])
      || ![screen.cols, screen.rows, screen.x, screen.y].every(item => Number.isSafeInteger(item) && Number(item) >= 0)
      || !Array.isArray(screen.lines) || !screen.lines.every(item => typeof item === 'string') || typeof screen.ansi !== 'string') return false
  }
  return true
}
function ownerJournal(value: unknown, identity: OwnerIdentity): OwnerJournal {
  if (!isObject(value) || value.token !== identity.token || value.version !== identity.version)
    throw new OwnerUnavailable('Retained journal identity mismatch')
  if (!hasKeys(value, ['token', 'version', 'observation', 'offset', 'pages', 'finished'], ['port', 'context', 'boot', 'subject', 'failure', 'cleanupFailure'])
    || typeof value.finished !== 'boolean' || !Number.isSafeInteger(value.offset) || Number(value.offset) < 0
    || !ownerObservation(value.observation) || !Array.isArray(value.pages) || value.pages.length > 257
    || !value.pages.every(page => isObject(page) && hasKeys(page, ['after', 'value'])
      && Number.isSafeInteger(page.after) && Number(page.after) >= 0 && ownerObservation(page.value))
    || value.failure !== undefined && typeof value.failure !== 'string' || value.cleanupFailure !== undefined && typeof value.cleanupFailure !== 'string')
    throw new OwnerUnavailable('Invalid retained process journal')
  if (value.subject !== undefined) readSubjectIdentity(value.subject)
  return value as OwnerJournal
}
function ownerFinished(journal: OwnerJournal): boolean {
  return journal.finished && journal.cleanupFailure === undefined && journal.observation.state === 'exited'
}
// A live owner keeps its acknowledged listener until its subject has ended and
// its final journal is written. A connection refused there, again and again,
// therefore means the owner process is gone. A timeout or any other answer
// proves nothing.
async function ownerGone(identity: OwnerIdentity, clock: Clock): Promise<boolean> {
  if (identity.port === undefined) return false
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await clock.wait(250)
    try {
      const response = await fetch(`http://127.0.0.1:${identity.port}/`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${identity.token}`},
        body: JSON.stringify({action: 'status'}), redirect: 'error', signal: AbortSignal.timeout(3000)})
      await response.body?.cancel()
      return false
    } catch (error) {if ((error as {cause?: {code?: unknown}}).cause?.code !== 'ECONNREFUSED') return false}
  }
  return true
}
async function ownerDirectory(directory: string): Promise<void> {
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || process.platform !== 'win32' && (info.mode & 0o077))
    throw new OwnerUnavailable('Process ownership requires a private directory')
}
async function ownerRecords(directory: string, starting = false) {
  await ownerDirectory(directory)
  if (!starting) {
    try {await lstat(join(directory, 'starting')); throw new OwnerUnavailable('Process owner admission is still pending')}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
  }
  const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
  return {identity, journal: ownerJournal(await ownerRead(join(directory, 'journal.json')), identity)}
}
// Windows refuses to replace a file while another process holds it open, even
// for reading: the backend reading a journal, or a scanner, made an owner's
// replace fail with EPERM, which ended a healthy service as an unknown one.
// The refusal lasts as long as that handle, so the replace waits for it within
// a bound of about 1.3 seconds; any other failure is reported at once.
export async function ownerWrite(path: string, value: unknown, replace: (from: string, to: string) => Promise<void> = rename,
  wait: (milliseconds: number) => Promise<void> = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))) {
  const staging = path + '.next'
  await writeFile(staging, JSON.stringify(value), {mode: 0o600})
  for (let delay = 5; ; delay *= 2) {
    try {return await replace(staging, path)}
    catch (error) {
      if (delay > 640 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await wait(delay)
    }
  }
}

// OS ownership is outside the backend process. The private bearer identity
// authenticates the original owner; retained PIDs are never execution authority.
// Journals contain observations, not credentials, argv, or machine execution.
export class ProcessOwners {
  readonly #directory: string
  readonly #configuration: Omit<OwnerConfiguration, 'sandbox'>
  readonly #clock: Clock
  readonly #predecessor: string | undefined
  #boot: Promise<ProcessBoot | undefined> | undefined
  // An owner started under the binding's predecessor identity, reproduced from
  // the current inputs, is still this binding's; new owners carry the version.
  constructor(directory: string, configuration: Omit<OwnerConfiguration, 'sandbox'>, clock: Clock, predecessor?: string) {
    this.#directory = directory; this.#configuration = configuration; this.#clock = clock; this.#predecessor = predecessor
  }
  #binds(version: string) {return version === this.#configuration.version || version === this.#predecessor}
  #currentBoot() {return this.#boot ??= processBoot(this.#configuration.environment)}

  async #termination(identity: OwnerIdentity) {
    if (!identity.boot) return
    const current = await this.#currentBoot()
    if (!current || current.host !== identity.boot.host || current.boot === identity.boot.boot) return
    return {reason: 'The original local operating system boot ended; prior process effects remain unconfirmed',
      host: current.host, previousBoot: identity.boot.boot, currentBoot: current.boot}
  }

  // Positive evidence that the original process has ended, or undefined when
  // it may live. A missing journal must not prevent authenticating a surviving
  // owner: the launch identity, written before fork, carries the boot. No exit
  // status, cleanup result or success of earlier effects is inferred.
  async termination(id: string) {
    const directory = await this.#path(id)
    const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
    if (!this.#binds(identity.version)) throw new OwnerUnavailable('Retained process owner binding changed')
    const rebooted = await this.#termination(identity)
    if (rebooted || !await ownerGone(identity, this.#clock)) return rebooted
    // The owner is gone on this boot, but its subject may outlive it.
    let journal: OwnerJournal
    try {journal = ownerJournal(await ownerRead(join(directory, 'journal.json')), identity)} catch {return}
    // A finished journal is attached as usual and reports its own outcome.
    if (ownerFinished(journal)) return
    const subject = journal.subject
    if (process.platform === 'win32') {
      // A running journal from before subjects were recorded came from a plain
      // local process (a boot, no screen), which libuv bound to the same job.
      if (!subject?.job && (subject || !identity.boot || journal.observation.screen || journal.observation.state === 'starting')) return
      return {reason: 'The original process owner exited on this boot; its process ended with the owner\'s job. Prior process effects remain unconfirmed', ...(subject ? {pid: subject.pid} : {})}
    }
    if (!subject?.start) return
    const ended = await terminateSubject(subject, this.#clock)
    return {reason: ended === 'terminated'
      ? 'The original process owner exited on this boot; its orphaned process group was terminated. Prior process effects remain unconfirmed'
      : 'The original process owner exited on this boot; its process group had already ended. Prior process effects remain unconfirmed', pid: subject.pid}
  }
  // Reset can stop original owners that survived a previous backend. It has no
  // launch authority. Validate the entire inventory before contacting any owner,
  // authenticate its original endpoint, then require durable terminal evidence.
  static async erase(directory: string): Promise<void> {
    try {await ownerDirectory(directory)} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
    const records: {directory: string; identity: OwnerIdentity; finished: boolean}[] = []
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) throw new OwnerUnavailable('Unknown retained process owner entry')
      const path = join(directory, entry.name)
      const {identity, journal} = await ownerRecords(path)
      records.push({directory: path, identity, finished: ownerFinished(journal)})
    }
    const boot = processBoot(Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)))
    // Bounded parallel cleanup avoids paying one complete stop deadline for
    // every independent owner. Join all accepted stops even when one refuses.
    for (let offset = 0; offset < records.length; offset += 8) {
      const results = await Promise.allSettled(records.slice(offset, offset + 8).map(async record => {
        if (!record.finished) {
          const process = new OwnedProcess(record.directory, record.identity, new SystemClock(), boot)
          const deadline = setTimeout(() => {void process.release()}, 35000)
          try {await process.ready; await process.stop(); await process.done}
          catch (cause) {throw new OwnerUnavailable('Reset cannot erase an unconfirmed process owner; original termination could not be confirmed', {cause})}
          finally {clearTimeout(deadline); await process.release()}
        }
        const current = await ownerRecords(record.directory)
        if (address(current.identity) !== address(record.identity) || !ownerFinished(current.journal))
          throw new OwnerUnavailable('Reset cannot erase an unconfirmed process owner')
      }))
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    }
    await rm(directory, {recursive: true})
  }
  async start(id: string, launch: Launch, added: Environment, redactions: readonly string[], signal?: AbortSignal, cleanup?: string, sandbox?: OwnerConfiguration['sandbox']): Promise<ProcessHandle> {
    await this.#prune(id)
    const directory = await this.#path(id, true)
    await mkdir(join(directory, 'starting'), {mode: 0o700}).catch(() => {throw new OwnerUnavailable('Process owner admission is locked; no command was repeated')})
    let token: string | undefined
    try {
      try {
        const {journal} = await ownerRecords(directory, true)
        if (!ownerFinished(journal))
          throw new OwnerUnavailable('Previous process termination is unconfirmed; no replacement was launched')
      } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        // A descriptor without its journal is uncertain, never a fresh slot.
        for (const name of ['owner.json', 'journal.json']) {
          try {await lstat(join(directory, name)); throw new OwnerUnavailable('Previous process owner has incomplete evidence')}
          catch (missing) {if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing}
        }
      }
      signal?.throwIfAborted()
      const boot = sandbox ? undefined : await this.#currentBoot()
      signal?.throwIfAborted()
      const identity: OwnerIdentity = {token: randomBytes(32).toString('hex'), version: this.#configuration.version,
        context: {cwd: launch.cwd, deadline: launch.timeout === null ? null : this.#clock.now() + launch.timeout}, ...(boot ? {boot} : {})}
      token = identity.token
      await writeFile(join(directory, 'starting/token'), token, {mode: 0o600})
      await ownerWrite(join(directory, 'owner.json'), identity)
      // Launch inputs and admitted credentials cross the private IPC channel. The
      // subject environment is never placed in argv or a persistent journal.
      const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
      // The owner resolves modules as this process does: its module preloads
      // come along, its V8 and inspector flags and its environment do not.
      const child = fork(fileURLToPath(new URL('./owner-worker.ts', import.meta.url)), [directory],
        {env: environment, execArgv: modulePreloads(process.execArgv), detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc']})
      const startup = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new OwnerUnavailable('Process owner start acknowledgement was lost; inspect the retained service')), 30000)
        child.once('message', value => {
          clearTimeout(timer)
          if (value && typeof value === 'object' && 'ready' in value && value.ready === true) resolve()
          else reject(new OwnerUnavailable('Process owner could not confirm startup; inspect its journal'))
        })
        child.once('error', () => {clearTimeout(timer); reject(new OwnerUnavailable('Process owner transport failed'))})
        child.once('exit', (code, signal) => {clearTimeout(timer); reject(new OwnerUnavailable(`Process owner exited before acknowledging startup (${signal ?? 'code ' + code})`))})
      })
      child.send({configuration: {...this.#configuration, ...(sandbox ? {sandbox} : {})}, launch, added, redactions, ...(cleanup ? {cleanup} : {})} satisfies OwnerStart, () => {})
      try {await startup}
      finally {if (child.connected) child.disconnect(); child.unref()}
      return await this.attach(id)
    } finally {
      const held = await readFile(join(directory, 'starting/token'), 'utf8').catch(() => undefined)
      if (held === token) await rm(join(directory, 'starting'), {recursive: true, force: true})
    }
  }
  async attach(id: string): Promise<ProcessHandle> {
    const directory = await this.#path(id)
    let identity: OwnerIdentity
    try {identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))}
    catch (error) {
      // start() writes the identity before forking: none means nothing ran.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ProcessAbsent('No process owner was started for this id; nothing was launched')
      throw new OwnerUnavailable('No retained process owner identity; the command was not relaunched')
    }
    if (!this.#binds(identity.version) || !/^[a-f0-9]{64}$/.test(identity.token)) throw new OwnerUnavailable('Retained process owner binding changed')
    const handle = new OwnedProcess(directory, identity, this.#clock, this.#currentBoot())
    await handle.ready
    return handle
  }
  async inspect(id: string) {
    const {identity, journal} = await ownerRecords(await this.#path(id))
    if (!this.#binds(identity.version)) throw new OwnerUnavailable('Retained journal identity mismatch')
    return journal
  }
  async active(): Promise<ReadonlyMap<string, 'command' | 'service' | 'unknown'>> {
    const active = new Map<string, 'command' | 'service' | 'unknown'>()
    const entries = await readdir(this.#directory, {withFileTypes: true}).catch(error => {if (error.code === 'ENOENT') return []; throw error})
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) {active.set(entry.name, 'unknown'); continue}
      let kind: 'command' | 'service' | 'unknown' = 'unknown'
      try {
        const directory = join(this.#directory, entry.name)
        await ownerDirectory(directory)
        const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
        if (await this.#termination(identity)) continue
        const {journal} = await ownerRecords(directory)
        kind = identity.context.deadline === null ? 'service' : 'command'
        if (ownerFinished(journal)) continue
      } catch {}
      active.set(entry.name, kind)
    }
    return active
  }
  async #prune(id: string) {
    await mkdir(this.#directory, {recursive: true, mode: 0o700})
    if (id.startsWith('command:') && [...(await this.active()).values()].filter(kind => kind !== 'service').length >= 8)
      throw new Refusal('Eight command owners remain live or unconfirmed; observe or stop the original sessions before starting another')
    const entries = (await readdir(this.#directory, {withFileTypes: true})).filter(item => item.isDirectory() && /^[a-f0-9]{64}$/.test(item.name))
    if (entries.length < 128 || entries.some(item => item.name === address(id).slice(7))) return
    const completed: {directory: string; time: number}[] = []
    for (const entry of entries) {
      const directory = join(this.#directory, entry.name)
      try {
        await ownerDirectory(directory)
        const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
        if (await this.#termination(identity) || ownerFinished((await ownerRecords(directory)).journal))
          completed.push({directory, time: (await lstat(join(directory, 'owner.json'))).mtimeMs})
      } catch {}
    }
    completed.sort((a, b) => a.time - b.time)
    let count = entries.length
    for (const entry of completed) {if (count < 128) break; await rm(entry.directory, {recursive: true, force: true}); count--}
    if (count >= 128) throw new Refusal('Retained process owner capacity reached; resolve existing unconfirmed processes before launching more')
  }
  async #path(id: string, create = false) {
    const directory = join(this.#directory, address(id).slice(7))
    if (create) await mkdir(directory, {recursive: true, mode: 0o700})
    await ownerDirectory(directory)
    return directory
  }
}

class OwnedProcess implements ProcessHandle {
  readonly ready: Promise<void>
  readonly done: Promise<void>
  readonly #directory: string
  readonly #identity: OwnerIdentity
  readonly #boot: Promise<ProcessBoot | undefined>
  readonly #observing = new AbortController()
  #observation: ProcessObservation = {stdout: '', stderr: '', cursor: 0, more: false, state: 'unknown', exitCode: null, signal: null, timedOut: false, truncated: false}
  #finished = false
  #cleanupFailure: Error | undefined
  #offset = 0
  #pages: OwnerJournal['pages'] = []
  #unavailable: string | undefined
  #stopping: Promise<void> | undefined
  constructor(directory: string, identity: OwnerIdentity, clock: Clock, boot: Promise<ProcessBoot | undefined>) {
    this.#directory = directory; this.#identity = identity
    this.#boot = boot
    this.ready = this.#refresh()
    this.done = this.ready.then(async () => {
      while (!this.#finished) {await clock.wait(250, this.#observing.signal); await this.#refresh()}
      if (this.#unavailable) throw new OwnerUnavailable(this.#unavailable)
      if (this.#cleanupFailure) throw this.#cleanupFailure
    })
    void this.done.catch(() => {})
  }
  get finished() {return this.#finished}
  get context() {return this.#identity.context}
  get cleanupFailure() {return this.#cleanupFailure}
  get cursor() {return this.#offset}
  // Releasing a temporary reset observer never kills or confirms an OS process.
  async release(): Promise<void> {this.#observing.abort(); await this.done.catch(() => {})}
  async #refresh() {
    try {
      const value = ownerJournal(await this.#request({action: 'status'}), this.#identity)
      this.#accept(value); this.#offset = value.offset
    } catch {
      let journal: OwnerJournal | undefined
      try {const accepted = ownerJournal(await ownerRead(join(this.#directory, 'journal.json')), this.#identity); this.#accept(accepted); journal = accepted} catch {}
      if (!journal || !ownerFinished(journal)) {
        this.#unavailable = 'Original process owner is unavailable; retained output does not confirm current process state or termination'
        this.#observation = {...this.#observation, state: 'unknown', reason: this.#unavailable}
        this.#cleanupFailure = new OwnerUnavailable(this.#unavailable)
      }
      this.#finished = true
    }
  }
  #accept(value: OwnerJournal) {
    ownerJournal(value, this.#identity)
    this.#observation = value.observation; this.#finished = value.finished
    this.#offset = value.offset; this.#pages = value.pages
    if (value.failure) this.#observation = {...this.#observation, reason: value.failure}
    if (value.cleanupFailure) this.#cleanupFailure = new Error(value.cleanupFailure)
  }
  async #request(value: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.#identity.boot) {
      const current = await this.#boot
      if (!current || current.host !== this.#identity.boot.host || current.boot !== this.#identity.boot.boot)
        throw new OwnerUnavailable('Original process endpoint belongs to another or unverified operating system boot')
    }
    if (!Number.isInteger(this.#identity.port) || this.#identity.port! < 1 || this.#identity.port! > 65535) throw new OwnerUnavailable('Owner endpoint was never acknowledged')
    const response = await fetch(`http://127.0.0.1:${this.#identity.port}/`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${this.#identity.token}`},
      body: JSON.stringify(value), redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(35000)]) : AbortSignal.timeout(3000)})
    if (response.headers.get('x-berry-owner') !== this.#identity.token) throw new OwnerUnavailable('Owner endpoint identity mismatch')
    const result = await response.json() as {value?: unknown; error?: string; refusal?: boolean}
    if (!response.ok || result.error) {if (result.refusal) throw new Refusal(result.error); throw new OwnerUnavailable(result.error ?? 'Owner request failed')}
    return result.value
  }
  async read(after?: number) {
    if (this.#finished) {
      if (this.#observation.screen || this.#unavailable || !this.#pages.length) return this.#observation
      const cursor = after ?? this.#offset, page = this.#pages.find(page => page.after === cursor)
      if (page) return page.value
      if (cursor === this.#pages.at(-1)?.value.cursor) return {...this.#observation, stdout: '', stderr: '',...(this.#observation.output===undefined ? {} : {output:''}), cursor, more: false}
      throw new Refusal(`This retained journal has no page at cursor ${cursor}. Its pages start at ${this.#pages.slice(0, 32).map(page => page.after).join(', ')}${this.#pages.length > 32 ? ', ...' : ''} and its output ends at ${this.#pages.at(-1)!.value.cursor}; use a cursor an earlier observation returned`)
    }
    // A read without a cursor is at the owner's current one. The copy kept
    // here lags an acknowledgement in flight, and the owner refuses a cursor
    // behind the output it has already released.
    return await this.#request({action: 'read', after}) as ProcessObservation
  }
  async observe(after: number, milliseconds: number, signal: AbortSignal) {
    if (this.#finished) return this.read(after)
    return await this.#request({action: 'observe', after, milliseconds}, signal) as ProcessObservation
  }
  async discard(after: number) {await this.#request({action: 'discard', after}); this.#offset = after}
  async write(chars: string, end: boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!chars && !end) return
    if (this.#finished) throw new Refusal('Original process is no longer writable; no input was repeated')
    await this.#request({action: 'write', chars, end}, signal)
  }
  async resize(cols: number, rows: number) {await this.#request({action: 'resize', cols, rows})}
  stop(): Promise<void> {
    return this.#stopping ??= (async () => {
      if (this.#unavailable) throw new OwnerUnavailable(this.#unavailable)
      // Cleanup has the host operation's allowance, not a status read's three
      // seconds. Reserve time for the final observation inside its 35s bound.
      // A lost receipt stays uncertain; concurrent callers share this one use.
      if (!this.#finished) {await this.#request({action: 'stop'}, AbortSignal.timeout(30000)); await this.#refresh()}
      if (this.#cleanupFailure) throw this.#cleanupFailure
    })()
  }
}
