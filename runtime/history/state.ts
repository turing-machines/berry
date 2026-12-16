import {name} from './name.ts'
import {scopedName} from './scoped-name.ts'
import type {History, Mutation} from './history.ts'
import type {Receipt} from './receipt.ts'
import type {Value} from '../memory/value.ts'
import {Content} from '../memory/content.ts'
import {CommitRefused, type Change, type Entry, type StateRow, type StateWrite} from './store.ts'

export type Write = Readonly<{request: string; expected: number | null; changes: readonly Mutation[]}>
export type StateEntry = Readonly<{key: string; version: number; value: Value}>
export type StateOperation =
  | Readonly<{key: string}>
  | Extract<Mutation, {value: Value}>
  | Readonly<{cas: true; key: string; expectedVersion: number; value: Value}>
export type StateDecision = (entry: StateEntry) => Readonly<{result: Value; replacement?: Value}>
type StateView = Readonly<{revision: number; entries: readonly StateEntry[]; next: string | null}>

export class State {
  static facilityNamespace(session: string, scope: string): string {
    return 'facility:' + scopedName(session, scope)
  }

  readonly #history: History
  readonly #namespace: string

  constructor(history: History, namespace: string) {
    this.#history = history
    this.#namespace = name(namespace)
  }

  async read(keys: readonly string[], signal?: AbortSignal): Promise<StateView> {return this.#view(await this.#history.read(this.#namespace, keys, signal))}
  async list(after: string | null, limit: number, signal?: AbortSignal): Promise<StateView> {return this.#view(await this.#history.list(this.#namespace, after, limit, signal))}

  static entry({key, version, content}: Entry): StateEntry {
    return Object.freeze({key, version, value: content?.value ?? null})
  }

  static replacement(entry: StateEntry, current: number, change: Change): StateRow {
    if (!change.content) throw new Error('State replacement requires a value')
    if (change.key !== entry.key || change.version !== entry.version) throw new CommitRefused('State key version conflict')
    if (current === Number.MAX_SAFE_INTEGER) throw new CommitRefused('State revisions are exhausted')
    return Object.freeze({key: change.key, version: current + 1, content: change.content})
  }

  prepare(write: Pick<Write, 'expected' | 'changes'>): StateWrite {
    return this.#history.prepareMutations(this.#namespace, write.expected, write.changes)
  }

  async write(write: Write): Promise<Receipt> {
    const request = name(write.request)
    const receipt = await this.#history.accept({kind: 'runtime', id: this.#history.runtimeId},
      {request: this.#request(request), durableReceipt: true, expected: null, generation: 0, claim: false,
        states: [this.prepare(write)], frames: [], content: []})
    return Object.freeze({...receipt, request})
  }

  async committedVersion(key: string, revision: number, signal: AbortSignal, session?: string): Promise<number> {
    const journal = session === undefined ? {kind: 'runtime' as const, id: this.#history.runtimeId} : {kind: 'session' as const, id: session}
    const version = await this.#history.stateVersion(journal, revision, this.#namespace, key, signal)
    if (version === null) throw new Error('State change is unavailable at the accepted revision')
    return version
  }

  async receipt(request: string): Promise<Receipt | null> {
    const receipt = await this.#history.receipt({kind: 'runtime', id: this.#history.runtimeId}, this.#request(name(request)))
    return receipt && Object.freeze({...receipt, request})
  }

  #request(request: string): string {
    return new Content({namespace: this.#namespace, request}, 8192).ref
  }

  #view(snapshot: Awaited<ReturnType<History['read' | 'list']>>): StateView {
    return Object.freeze({...snapshot, entries: Object.freeze(snapshot.entries.map(State.entry))})
  }
}
