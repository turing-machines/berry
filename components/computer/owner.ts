import {fork} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdir, lstat, readFile, writeFile, rename, rm, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {address} from '../../machine/memory/value.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {SandboxConfiguration} from '../sandbox/contract.ts'
import type {Launch, ProcessHandle, ProcessObservation} from '../../machine/computer.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'

export type OwnerConfiguration = {version: string; component: string; directory: string; workspace?: string; environment: Readonly<Record<string, string>>; secretNamespace?: string;
  sandbox?: {component: string; configuration: SandboxConfiguration; workspace: string; environment: Readonly<Record<string, string>>}}
export type OwnerStart = {configuration: OwnerConfiguration; launch: Launch; added: Environment; redactions: readonly string[]; cleanup?: string}
export type OwnerIdentity = {token: string; version: string; port?: number; context: {cwd: string; deadline: number | null}}
export type OwnerJournal = {token: string; version: string; observation: ProcessObservation; offset: number;
  pages: {after: number; value: ProcessObservation}[]; finished: boolean; failure?: string; cleanupFailure?: string}
export class OwnerUnavailable extends Error {}

export async function ownerRead<T>(path: string): Promise<T> {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw new Error('Invalid process owner record')
  return JSON.parse(await readFile(path, 'utf8')) as T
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
  readonly #configuration: OwnerConfiguration
  readonly #clock: Clock
  constructor(directory: string, configuration: OwnerConfiguration, clock: Clock) {
    this.#directory = directory; this.#configuration = configuration; this.#clock = clock
  }
  async start(id: string, launch: Launch, added: Environment, redactions: readonly string[], signal?: AbortSignal, cleanup?: string): Promise<ProcessHandle> {
    await this.#prune(id)
    const directory = await this.#path(id, true)
    await mkdir(join(directory, 'starting'), {mode: 0o700}).catch(() => {throw new OwnerUnavailable('Process owner admission is locked; no command was repeated')})
    let token: string | undefined
    try {
      try {
        const prior = await ownerRead<OwnerIdentity>(join(directory, 'owner.json'))
        const journal = await ownerRead<OwnerJournal>(join(directory, 'journal.json'))
        if (prior.token !== journal.token || !journal.finished || journal.cleanupFailure || journal.observation.state !== 'exited')
          throw new OwnerUnavailable('Previous process termination is unconfirmed; no replacement was launched')
      } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        // A descriptor without its journal is uncertain, never a fresh slot.
        try {await lstat(join(directory, 'owner.json')); throw new OwnerUnavailable('Previous process owner has no final journal')}
        catch (missing) {if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing}
      }
      signal?.throwIfAborted()
      const identity: OwnerIdentity = {token: randomBytes(32).toString('hex'), version: this.#configuration.version,
        context: {cwd: launch.cwd, deadline: launch.timeout === null ? null : this.#clock.now() + launch.timeout}}
      token = identity.token
      await writeFile(join(directory, 'starting/token'), token, {mode: 0o600})
      await ownerWrite(join(directory, 'owner.json'), identity)
      // Launch inputs and admitted credentials cross the private IPC channel. The
      // subject environment is never placed in argv or a persistent journal.
      const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'LANG'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
      const child = fork(fileURLToPath(new URL('./owner-worker.ts', import.meta.url)), [directory],
        {env: environment, execArgv: [], detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc']})
      const startup = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new OwnerUnavailable('Process owner start acknowledgement was lost; inspect the retained service')), 30000)
        child.once('message', value => {
          clearTimeout(timer)
          if (value && typeof value === 'object' && 'ready' in value && value.ready === true) resolve()
          else reject(new OwnerUnavailable('Process owner could not confirm startup; inspect its journal'))
        })
        child.once('error', () => {clearTimeout(timer); reject(new OwnerUnavailable('Process owner transport failed'))})
        child.once('exit', () => {clearTimeout(timer); reject(new OwnerUnavailable('Process owner exited before acknowledging startup'))})
      })
      child.send({configuration: this.#configuration, launch, added, redactions, ...(cleanup ? {cleanup} : {})} satisfies OwnerStart, () => {})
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
    try {identity = await ownerRead<OwnerIdentity>(join(directory, 'owner.json'))}
    catch {throw new OwnerUnavailable('No retained process owner identity; the command was not relaunched')}
    if (identity.version !== this.#configuration.version || !/^[a-f0-9]{64}$/.test(identity.token)) throw new OwnerUnavailable('Retained process owner binding changed')
    const handle = new OwnedProcess(directory, identity, this.#clock)
    await handle.ready
    return handle
  }
  async inspect(id: string) {
    const directory = await this.#path(id), identity = await ownerRead<OwnerIdentity>(join(directory, 'owner.json'))
    const journal = await ownerRead<OwnerJournal>(join(directory, 'journal.json'))
    if (identity.version !== this.#configuration.version || journal.token !== identity.token || journal.version !== identity.version) throw new OwnerUnavailable('Retained journal identity mismatch')
    return journal
  }
  async active(): Promise<ReadonlyMap<string, 'command' | 'service' | 'unknown'>> {
    const active = new Map<string, 'command' | 'service' | 'unknown'>()
    const entries = await readdir(this.#directory, {withFileTypes: true}).catch(error => {if (error.code === 'ENOENT') return []; throw error})
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue
      let kind: 'command' | 'service' | 'unknown' = 'unknown'
      try {
        const root = join(this.#directory, entry.name), identity = await ownerRead<OwnerIdentity>(join(root, 'owner.json'))
        kind = identity.context.deadline === null ? 'service' : 'command'
        const journal = await ownerRead<OwnerJournal>(join(root, 'journal.json'))
        if (journal.token === identity.token && journal.finished && !journal.cleanupFailure && journal.observation.state === 'exited') continue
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
        const journal = await ownerRead<OwnerJournal>(join(directory, 'journal.json'))
        if (journal.finished && !journal.cleanupFailure && journal.observation.state === 'exited') completed.push({directory, time: (await lstat(join(directory, 'journal.json'))).mtimeMs})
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
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink() || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('Process ownership requires a private directory')
    return directory
  }
}

class OwnedProcess implements ProcessHandle {
  readonly ready: Promise<void>
  readonly done: Promise<void>
  readonly #directory: string
  readonly #identity: OwnerIdentity
  #observation: ProcessObservation = {stdout: '', stderr: '', cursor: 0, more: false, state: 'unknown', exitCode: null, signal: null, timedOut: false, truncated: false}
  #finished = false
  #cleanupFailure: Error | undefined
  #offset = 0
  #pages: OwnerJournal['pages'] = []
  #unavailable: string | undefined
  constructor(directory: string, identity: OwnerIdentity, clock: Clock) {
    this.#directory = directory; this.#identity = identity
    this.ready = this.#refresh()
    this.done = this.ready.then(async () => {
      while (!this.#finished) {await clock.wait(250); await this.#refresh()}
      if (this.#unavailable) throw new OwnerUnavailable(this.#unavailable)
      if (this.#cleanupFailure) throw this.#cleanupFailure
    })
    void this.done.catch(() => {})
  }
  get finished() {return this.#finished}
  get context() {return this.#identity.context}
  get cleanupFailure() {return this.#cleanupFailure}
  get cursor() {return this.#offset}
  async #refresh() {
    try {
      const value = await this.#request({action: 'status'}) as OwnerJournal
      this.#accept(value); this.#offset = value.offset
    } catch {
      let journal: OwnerJournal | undefined
      try {journal = await ownerRead<OwnerJournal>(join(this.#directory, 'journal.json')); this.#accept(journal)} catch {}
      if (!journal || journal.token !== this.#identity.token || !journal.finished || journal.cleanupFailure) {
        this.#unavailable = 'Original process owner is unavailable; retained output does not confirm current process state or termination'
        this.#observation = {...this.#observation, state: 'unknown', reason: this.#unavailable}
        this.#cleanupFailure = new OwnerUnavailable(this.#unavailable)
      }
      this.#finished = true
    }
  }
  #accept(value: OwnerJournal) {
    if (value.token !== this.#identity.token || value.version !== this.#identity.version || !value.observation) throw new OwnerUnavailable('Process owner identity mismatch')
    this.#observation = value.observation; this.#finished = value.finished
    this.#offset = value.offset; this.#pages = value.pages
    if (value.failure) this.#observation = {...this.#observation, reason: value.failure}
    if (value.cleanupFailure) this.#cleanupFailure = new Error(value.cleanupFailure)
  }
  async #request(value: unknown, signal?: AbortSignal): Promise<unknown> {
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
      if (cursor === this.#pages.at(-1)?.value.cursor) return {...this.#observation, stdout: '', stderr: '', cursor, more: false}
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
  async stop() {
    if (this.#unavailable) throw new OwnerUnavailable(this.#unavailable)
    if (!this.#finished) {await this.#request({action: 'stop'}); await this.#refresh()}
    if (this.#cleanupFailure) throw this.#cleanupFailure
  }
}
