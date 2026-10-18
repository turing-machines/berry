import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import {rm, mkdir, rename, lstat, writeFile, readdir} from 'node:fs/promises'
import { join } from 'node:path'
import { History } from '../machine/history/history.ts'
import { FileStore } from '../adapters/stores/file.ts'
import {State, stateUpdates, type StateWrite} from '../machine/history/state.ts'
import type {StoreRecord} from '../machine/history/store.ts'
import {address, encode, type Json} from '../machine/memory/value.ts'
import {credentialImports} from '../machine/secrets.ts'
import {isObject} from '../utils/object.ts'
import {retainCloudAccount} from './cloud-account.ts'
import {ProcessOwners} from '../components/computer/owner.ts'
import {HostComputerResource} from '../components/computer/host-resource.ts'
import {Installations} from '../machine/installations.ts'
import {Bindings} from '../machine/control/bindings.ts'
import type {Machine} from '../machine/machine.ts'
import {Logger} from '../utils/log.ts'

export type ResetState = Omit<StateWrite, 'version'>
type RetainedSetup = Readonly<{entries: readonly ResetState[]; values?: readonly Json[]}>
type Request = {machineId: string; generation: number; retained?: {revision: number; entries: ResetState[]; roots: string[]}}

/** Reset activity and workspace data without undoing the person's machine setup. */
export async function retainMachineSetup(state: State, history: Pick<History, 'value'>,
  configuration?: () => Promise<RetainedSetup>): Promise<RetainedSetup> {
  const entries = new Map((await retainCloudAccount(state)).map(entry => [encode([entry.namespace, entry.key]), entry]))
  for (const namespace of ['machine.components', 'machine.component-packages', 'machine.permissions',
    'machine.secrets', 'machine.secret-references', credentialImports]) {
    let after = ''
    for (;;) {
      const keys = state.keys(namespace, '', after, 256)
      for (const key of keys) {
        const {value} = await state.get(namespace, key)
        // A pending import fences a component's original State version. Do not
        // rebase it or repeat its uncertain custody write in a new generation.
        if (namespace === credentialImports && isObject(value) && value.status === 'pending')
          throw new Error('Finish the interrupted credential import before resetting this machine; no data was erased')
        entries.set(encode([namespace, key]), {namespace, key, value})
      }
      if (keys.length < 256) break
      after = keys.at(-1)!
    }
  }
  const initialization = await state.get('machine.configuration', 'components')
  if (initialization.version) entries.set(encode(['machine.configuration', 'components']),
    {namespace: 'machine.configuration', key: 'components', value: initialization.value})
  const source = await state.get('machine.configuration', 'source')
  if (source.version) entries.set(encode(['machine.configuration', 'source']),
    {namespace: 'machine.configuration', key: 'source', value: source.value})
  // Read the same configuration owner used at ordinary opening, without binding
  // implementations or starting agents. No reset-only agent list is introduced.
  if (!configuration && !(history instanceof History)) throw new Error('Offline configuration capture requires History')
  const installations = await (configuration ? configuration() : (await Installations.open(history as History, new Bindings([]), state)).retainConfiguration())
  return {entries: [...entries.values(), ...installations.entries], values: installations.values ?? []}
}

// Only a dedicated desktop machine directory is owned here. A server's arbitrary
// project workspace is never implicitly granted to this destructive operation.
export class Reset {
  readonly #directory: string
  readonly #retain: (state: State, history: History) => Promise<RetainedSetup>
  readonly #progress: (phase: string) => void
  readonly #log: Logger
  #prepared: Readonly<{revision: number; records: readonly StoreRecord[]}> | undefined
  constructor(directory: string, retain: (state: State, history: History) => Promise<RetainedSetup> = async () => ({entries: []}), progress: (phase: string) => void = () => {}, log = Logger.silent()) {
    this.#directory = directory; this.#retain = retain; this.#progress = progress; this.#log = log.scope('reset')
  }
  get pending(): boolean { return existsSync(join(this.#directory, 'reset-pending.json')) }

  request(machineId: string, generation: number): void {
    writeFileSync(join(this.#directory, 'reset-pending.json'), JSON.stringify({ machineId, generation }),
      { flag: 'wx', mode: 0o600, flush: true })
  }

  async capture(machine: Machine): Promise<void> {
    if (!this.pending) return
    if (!machine.state) throw new Error('Reset requires configured machine State')
    const file = join(this.#directory, 'reset-pending.json'), request = JSON.parse(readFileSync(file, 'utf8')) as Request
    if (request.machineId !== machine.id || request.generation !== machine.generation) throw new Error('Reset does not match the closing machine')
    if (request.retained) return
    this.#progress('reset-settings')
    const started = this.#log.time()
    const retained = await retainMachineSetup(machine.state, machine, () => machine.retainedConfiguration())
    this.#log.emit('info', 'reset.selection', {machineId: machine.id, outcome: 'completed', durationMs: this.#log.elapsed(started), count: retained.entries.length})
    await this.#capture(file, request, retained, machine)
  }

  async #capture(file: string, request: Request, retained: RetainedSetup, history: Pick<History, 'revision' | 'replacement'>): Promise<void> {
    const started = this.#log.time()
    request.retained = {revision: history.revision, entries: [...retained.entries], roots: [...new Set((retained.values ?? []).map(address))]}
    this.#prepared = {revision: history.revision, records: await this.#replacement(history, request.retained)}
    this.#log.emit('info', 'reset.content', {machineId: request.machineId, outcome: 'completed', durationMs: this.#log.elapsed(started),
      bytes: this.#prepared.records.reduce((sum, item) => sum + Buffer.byteLength(item.record), 0)})
    const writing = this.#log.time()
    writeFileSync(file + '.tmp', JSON.stringify(request), {mode: 0o600, flush: true})
    renameSync(file + '.tmp', file)
    this.#log.emit('info', 'reset.prepared', {machineId: request.machineId, outcome: 'completed', durationMs: this.#log.elapsed(writing), revision: history.revision})
  }

  #replacement(history: Pick<History, 'replacement'>, retained: NonNullable<Request['retained']>) {
    return history.replacement(stateUpdates(retained.entries.map(entry => ({...entry, version: 0}))),
      retained.entries.map(entry => entry.value), retained.roots)
  }

  // A reset proceeds over the earlier generation's unconfirmed cleanup and
  // keeps what failed for diagnosis.
  unconfirmed(error: unknown): void {
    const errors = error instanceof AggregateError ? error.errors : [error]
    writeFileSync(join(this.#directory, 'reset-cleanup.json'), JSON.stringify({at: Date.now(),
      errors: errors.map(error => error instanceof Error ? error.message : 'Resource cleanup unconfirmed')}), {mode: 0o600, flush: true})
  }

  async complete(): Promise<void> {
    if (!this.pending) return
    const file = join(this.#directory, 'reset-pending.json')
    const request = JSON.parse(readFileSync(file, 'utf8')) as Request
    if (typeof request.machineId !== 'string' || !Number.isSafeInteger(request.generation) || request.generation < 0) throw new Error('Invalid pending reset')
    const state = join(this.#directory, 'machine.sqlite')
    if (!existsSync(state) && !existsSync(state + '.reset')) throw new Error('Pending reset has no machine history')
    this.#progress('reset-history')
    const retained = request.retained
    if (retained && (!Number.isSafeInteger(retained.revision) || retained.revision <= request.generation
      || !Array.isArray(retained.entries) || !Array.isArray(retained.roots))) throw new Error('Invalid retained reset preparation')
    let replacement = this.#prepared?.revision === retained?.revision ? this.#prepared?.records : undefined
    // The normal live path already owns selected pages in memory. After a crash,
    // the original database still owns them: regenerate from it once. No copied
    // program snapshot is another durable source of truth.
    if (!replacement) {
      const history = await History.open(new FileStore(state), () => {throw new Error('Pending reset has no machine history')})
      try {
        if (history.machineId !== request.machineId || history.generation < request.generation) throw new Error('Reset does not match this machine generation')
        if (history.generation === request.generation) {
          if (retained && retained.revision !== history.revision) throw new Error('History changed after reset preparation')
          if (!retained) {
            this.#progress('reset-settings')
            await this.#capture(file, request, await this.#retain(new State(history), history), history)
            replacement = this.#prepared!.records
          } else replacement = await this.#replacement(history, retained)
        } else if (retained) {
          if (history.generation !== retained.revision) throw new Error('Reset retention does not match the new generation')
          const restored = new State(history)
          for (const entry of retained.entries) {
            const current = await restored.get(entry.namespace, entry.key)
            if (!current.version || address(current.value) !== address(entry.value)) throw new Error('Retained setup changed before reset completed')
          }
        }
      } finally {await history.close()}
    }
    if (replacement) {
      const restoring = this.#log.time()
      await History.erase(new FileStore(state, {erasing: true}), {machineId: request.machineId, generation: request.generation,
        revision: request.retained!.revision}, async () => {
        this.#progress('reset-processes')
        await this.#cleanup(state, request.generation)
        this.#progress('reset-erasing')
      }, replacement)
      this.#log.emit('info', 'reset.restored', {machineId: request.machineId, outcome: 'completed', durationMs: this.#log.elapsed(restoring),
        count: request.retained!.entries.length, generation: request.retained!.revision})
    }
    this.#prepared = undefined
    await mkdir(join(this.#directory, 'workspace'), {recursive: true})
    unlinkSync(file)
    // Publication and UI readiness do not wait for traversal of discarded files.
    // Unconfirmed native-owner journals remain private evidence; no stop is
    // invented, no old program is replayed and no retired data is reopened.
    const retired = join(this.#directory, 'reset-discard', String(request.generation))
    void rm(join(retired, 'workspace'), {recursive: true, force: true, maxRetries: 3, retryDelay: 100})
      .catch(error => writeFile(join(retired, 'cleanup-error.json'), JSON.stringify({phase: 'workspace', code: error?.code ?? 'unknown'}), {mode: 0o600}))
      .catch(() => {})
  }

  async #cleanup(state: string, generation: number): Promise<void> {
    const workspace = join(this.#directory, 'workspace')
    if (existsSync(workspace) && (lstatSync(workspace).isSymbolicLink() || !lstatSync(workspace).isDirectory()))
      throw new Error('Reset workspace must be an owned directory')
    const retired = join(this.#directory, 'reset-discard', String(generation))
    await mkdir(retired, {recursive: true, mode: 0o700})
    for (const directory of [join(this.#directory, 'reset-discard'), retired]) {
      const info = await lstat(directory)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Reset disposal requires owned directories')
    }
    const retire = async (source: string, name: string) => {
      if (!existsSync(source)) return
      const info = await lstat(source)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Reset cannot retire an unowned directory')
      const destination = join(retired, name)
      if (existsSync(destination)) throw new Error('Reset disposal destination already exists')
      await rename(source, destination)
    }
    const failures = []
    for (const [suffix, erase] of [['.processes', ProcessOwners.erase], ['.host-processes', HostComputerResource.erase]] as const) {
      const started = this.#log.time()
      try {await erase(state + suffix)}
      catch (error) {
        // Reset revokes this generation even if an old external process lost
        // its owner. Move private evidence out of new admission's namespace.
        failures.push({owner: suffix, error: error instanceof Error ? error.message : 'Original resource cleanup unconfirmed'})
        await retire(state + suffix, suffix.slice(1))
      }
      this.#log.emit('info', 'reset.processes', {phase: suffix === '.processes' ? 'local' : 'host',
        outcome: failures.some(item => item.owner === suffix) ? 'unknown' : 'completed', durationMs: this.#log.elapsed(started)})
    }
    if (failures.length) await writeFile(join(retired, 'process-cleanup.json'), JSON.stringify({generation, failures}), {mode: 0o600, flush: true})
    this.#progress('reset-erasing')
    if (existsSync(workspace)) {
      // The directory identity is part of accepted workspace Tool contracts.
      // Keep that owned root; move only immediate entries without traversing
      // their contents. Recursive reclamation is outside reset publication.
      const destination = join(retired, 'workspace')
      await mkdir(destination, {recursive: true, mode: 0o700})
      const info = await lstat(destination)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Reset disposal requires an owned workspace directory')
      const names = await readdir(workspace)
      for (let offset = 0; offset < names.length; offset += 16) {
        const results = await Promise.allSettled(names.slice(offset, offset + 16).map(async name => {
          const target = join(destination, name)
          if (existsSync(target)) throw new Error('Reset disposal entry already exists')
          await rename(join(workspace, name), target)
        }))
        const failed = results.find(result => result.status === 'rejected')
        if (failed?.status === 'rejected') throw failed.reason
      }
    }
  }
}
