import { existsSync, lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import {rm} from 'node:fs/promises'
import { join } from 'node:path'
import { History } from '../machine/history/history.ts'
import { FileStore } from '../adapters/stores/file.ts'
import {State, type StateWrite} from '../machine/history/state.ts'
import {address, encode, type Json} from '../machine/memory/value.ts'
import {references} from '../machine/memory/memory.ts'
import {credentialImports} from '../machine/secrets.ts'
import {isObject} from '../utils/object.ts'
import {retainCloudAccount} from './cloud-account.ts'
import {ProcessOwners} from '../components/computer/owner.ts'
import {HostComputerResource} from '../components/computer/host-resource.ts'
import {Installations} from '../machine/installations.ts'
import {Bindings} from '../machine/control/bindings.ts'

export type ResetState = Omit<StateWrite, 'version'>
type RetainedSetup = Readonly<{entries: readonly ResetState[]; values?: readonly Json[]}>
type Request = {machineId: string; generation: number; retained?: {generation: number; entries: ResetState[]; values: Json[]}}

/** Reset activity and workspace data without undoing the person's machine setup. */
export async function retainMachineSetup(state: State, history: History): Promise<RetainedSetup> {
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
  const installations = await (await Installations.open(history, new Bindings([]), state)).retainConfiguration()
  return {entries: [...entries.values(), ...installations.entries], values: installations.values}
}

// Only a dedicated desktop machine directory is owned here. A server's arbitrary
// project workspace is never implicitly granted to this destructive operation.
export class Reset {
  readonly #directory: string
  readonly #retain: (state: State, history: History) => Promise<RetainedSetup>
  readonly #progress: (phase: string) => void
  constructor(directory: string, retain: (state: State, history: History) => Promise<RetainedSetup> = async () => ({entries: []}), progress: (phase: string) => void = () => {}) {
    this.#directory = directory; this.#retain = retain; this.#progress = progress
  }
  get pending(): boolean { return existsSync(join(this.#directory, 'reset-pending.json')) }

  request(machineId: string, generation: number): void {
    writeFileSync(join(this.#directory, 'reset-pending.json'), JSON.stringify({ machineId, generation }),
      { flag: 'wx', mode: 0o600, flush: true })
  }

  async complete(): Promise<void> {
    if (!this.pending) return
    const file = join(this.#directory, 'reset-pending.json')
    const request = JSON.parse(readFileSync(file, 'utf8')) as Request
    if (typeof request.machineId !== 'string' || !Number.isSafeInteger(request.generation) || request.generation < 0) throw new Error('Invalid pending reset')
    const state = join(this.#directory, 'machine.sqlite')
    if (!existsSync(state)) throw new Error('Pending reset has no machine history')
    // Capture after shutdown, under the same exclusive writer lock as erasure.
    // The existing reset intent carries only retained State and content, never
    // credential values. A crash cannot separate custody from its configured consumers.
    this.#progress('reset-history')
    // Once capture is durable, the original generation need not be decoded a
    // second time on recovery. Its exact boundary is fenced under the writer
    // lock; History.erase refuses stale preparation and never re-erases a newer
    // generation. Reopen only the resulting small history for restoration.
    if (request.retained) {
      if (!Number.isSafeInteger(request.retained.generation) || request.retained.generation <= request.generation
        || !Array.isArray(request.retained.entries) || !Array.isArray(request.retained.values)) throw new Error('Invalid retained reset preparation')
      await History.erase(new FileStore(state), {machineId: request.machineId, generation: request.generation, revision: request.retained.generation}, async () => {
        this.#progress('reset-processes')
        await this.#cleanup(state)
        this.#progress('reset-erasing')
      })
    }
    const history = await History.open(new FileStore(state), () => {throw new Error('Pending reset has no machine history')})
    try {
      if (history.machineId !== request.machineId || history.generation < request.generation) throw new Error('Reset does not match this machine generation')
      if (history.generation === request.generation) {
        if (request.retained && request.retained.generation !== history.revision) throw new Error('History changed after reset preparation')
        if (!request.retained) {
          this.#progress('reset-settings')
          const retained = await this.#retain(new State(history), history), entries = [...retained.entries], values = new Map<string, Json>()
          const visit = async (ref: string) => {
            if (values.has(ref)) return
            const value = await history.value(ref); values.set(ref, value)
            for (const child of references(value)) await visit(child)
          }
          for (const entry of entries) for (const ref of references(entry.value)) await visit(ref)
          for (const value of retained.values ?? []) await visit(address(value))
          request.retained = {generation: history.revision, entries, values: [...values.values()]}
          writeFileSync(file + '.tmp', JSON.stringify(request), {mode: 0o600, flush: true})
          renameSync(file + '.tmp', file)
        }
        this.#progress('reset-processes')
        await this.#cleanup(state)
        this.#progress('reset-erasing')
        await history.reset(request.generation)
      }
      if (request.retained) {
        this.#progress('reset-restoring')
        const retained = request.retained
        if (retained.generation !== history.generation || !Array.isArray(retained.entries) || !Array.isArray(retained.values)) throw new Error('Reset retention does not match the new generation')
        const restored = new State(history)
        for (let offset = 0; offset < retained.entries.length; offset += 32) {
          const writes: StateWrite[] = []
          for (const entry of retained.entries.slice(offset, offset + 32)) {
            const current = await restored.get(entry.namespace, entry.key)
            if (current.version) {
              if (encode(current.value) !== encode(entry.value)) throw new Error('Retained setup changed before reset completed')
            } else writes.push({...entry, version: 0})
          }
          if (writes.length) await history.transaction(transaction => restored.commitBatch(transaction, writes,
            retained.values.filter(value => !history.has(address(value)))))
        }
      }
    } finally {await history.close()}
    unlinkSync(file)
  }

  async #cleanup(state: string): Promise<void> {
    const workspace = join(this.#directory, 'workspace')
    if (existsSync(workspace) && (lstatSync(workspace).isSymbolicLink() || !lstatSync(workspace).isDirectory()))
      throw new Error('Reset workspace must be an owned directory')
    await ProcessOwners.erase(state + '.processes')
    await HostComputerResource.erase(state + '.host-processes')
    this.#progress('reset-erasing')
    if (existsSync(workspace)) {
      const names = readdirSync(workspace)
      for (let offset = 0; offset < names.length; offset += 4) {
        const results = await Promise.allSettled(names.slice(offset, offset + 4)
          .map(name => rm(join(workspace, name), {recursive: true, force: true})))
        const failure = results.find(result => result.status === 'rejected')
        if (failure?.status === 'rejected') throw failure.reason
      }
    }
  }
}
