import {decodeCheckpoint, decodeContent, decodeState, type RawCheckpoint, type RawContent, type RawStatePage} from './records.ts'
import type {Content} from '../../runtime/memory/content.ts'
import type {FilePageRange, PageSink} from '../../runtime/memory/file.ts'
import type {Commit, Checkpoint, EventPage, EventRange, FrameKey, FrameSelection, JournalPage, OwnedSession, Scope, SessionFilter, StateRows, StateScope, StateSelection, Store, StoreLimits, WakeCursor, WakePage} from '../../runtime/history/store.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import {prepareCommit, type StorageCommit} from './commit.ts'
import type {Inventory} from './sqlite-inspection.ts'

export type DataRequest =
  | {operation: 'commit'; commit: StorageCommit}
  | {operation: 'release'; scope: Scope; expected: number; owner: string | null}
  | {operation: 'openFile'; scope: Scope}
  | {operation: 'stageFile'; handle: string; index: number; bytes: Uint8Array}
  | {operation: 'discardFile'; handle: string}
  | {operation: 'filePage'; scope: Scope; root: string; range: FilePageRange}
  | {operation: 'checkpoint'; scope: Scope; limit: number; selection?: FrameSelection; after?: FrameKey | null; at?: number}
  | {operation: 'events'; scope: Scope; range: EventRange}
  | {operation: 'sessions'; runtime: string; filter: SessionFilter; limit: number}
  | {operation: 'owned'; runtime: string; after: string; limit: number; custody: string}
  | {operation: 'pending'; runtime: string; at: number; after: WakeCursor | null; limit: number}
  | {operation: 'content'; scope: Scope; refs: readonly string[]}
  | {operation: 'receipt'; scope: Scope; request: string}
  | {operation: 'admissionReceipt'; scope: Scope}
  | {operation: 'stateVersion'; scope: Scope; revision: number; namespace: string; key: string}
  | {operation: 'snapshot'; scope: StateScope; selection: StateSelection}
  | {operation: 'volumeRuntime'; expected?: string}

export type Request = DataRequest
  | {operation: 'inventory'; runtime: string}
  | {operation: 'sessionIds'; runtime: string; after: string; limit: number}
  | {operation: 'close'}

export type Result = Receipt | RawCheckpoint | EventPage | JournalPage | readonly OwnedSession[] | WakePage
  | readonly RawContent[] | RawStatePage | Inventory | readonly string[] | Uint8Array | string | number | boolean | null

export type Reply =
  | {id: number; result: Result}
  | {id: number; progress: 'inventory'}
  | {id: number; error: string; refused: boolean | 'expired'; scope?: string}
  | {phase: 'database' | 'schema'}

export class SQLiteClient implements Store {
  readonly limits: StoreLimits
  readonly #submit: (request: DataRequest) => Promise<Result>

  constructor(limits: StoreLimits, submit: (request: DataRequest) => Promise<Result>) {
    this.limits = Object.freeze({entries: limits.entries, valueBytes: limits.valueBytes})
    this.#submit = submit
  }

  protected bound(count: number): void {
    if (!Number.isSafeInteger(count) || count < 1 || count > this.limits.entries) throw new Error('History entry limit exceeded')
  }

  async commit(proposal: Commit): Promise<Receipt> {
    return await this.#submit({operation: 'commit', commit: prepareCommit(proposal, this.limits)}) as Receipt
  }

  async release(scope: Scope, expected: number, owner: string | null): Promise<void> {
    await this.#submit({operation: 'release', scope, expected, owner})
  }

  readonly files = Object.freeze({
    stage: async (scope: Scope): Promise<PageSink> => {
      const handle = await this.#submit({operation: 'openFile', scope}) as string
      let closed: Promise<void> | undefined
      return Object.freeze({
        handle,
        append: async (index: number, bytes: Uint8Array) => {
          await this.#submit({operation: 'stageFile', handle, index, bytes})
        },
        discard: () => closed ??= (async () => {
          while (await this.#submit({operation: 'discardFile', handle})) {}
        })(),
      })
    },
    page: async (scope: Scope, root: string, range: FilePageRange) =>
      await this.#submit({operation: 'filePage', scope, root, range}) as Uint8Array,
  })

  async checkpoint(scope: Scope, limit: number, selection?: FrameSelection, after?: FrameKey | null, at?: number): Promise<Checkpoint> {
    this.bound(limit)
    const raw = await this.#submit({operation: 'checkpoint', scope, limit, ...(selection !== undefined && {selection}), ...(after !== undefined && {after}), ...(at !== undefined && {at})}) as RawCheckpoint
    return decodeCheckpoint(raw, this.limits.valueBytes)
  }

  async events(scope: Scope, range: EventRange): Promise<EventPage> {
    this.bound(range.limit)
    return await this.#submit({operation: 'events', scope, range}) as EventPage
  }

  async sessions(runtime: string, filter: SessionFilter, limit: number): Promise<JournalPage> {
    this.bound(limit)
    return await this.#submit({operation: 'sessions', runtime, filter, limit}) as JournalPage
  }

  async owned(runtime: string, after: string, limit: number, custody: string): Promise<readonly OwnedSession[]> {
    this.bound(limit)
    return await this.#submit({operation: 'owned', runtime, after, limit, custody}) as readonly OwnedSession[]
  }

  async pending(runtime: string, at: number, after: WakeCursor | null, limit: number): Promise<WakePage> {
    this.bound(limit)
    return await this.#submit({operation: 'pending', runtime, at, after, limit}) as WakePage
  }

  async content(scope: Scope, refs: readonly string[]): Promise<readonly Content[]> {
    if (!refs.length) return []
    this.bound(refs.length)
    const rows = await this.#submit({operation: 'content', scope, refs}) as readonly RawContent[]
    return decodeContent(rows, this.limits.valueBytes)
  }

  async receipt(scope: Scope, request: string): Promise<Receipt | null> {
    return await this.#submit({operation: 'receipt', scope, request}) as Receipt | null
  }

  async admissionReceipt(scope: Scope): Promise<Receipt | null> {
    return await this.#submit({operation: 'admissionReceipt', scope}) as Receipt | null
  }

  async stateVersion(scope: Scope, revision: number, namespace: string, key: string): Promise<number | null> {
    return await this.#submit({operation: 'stateVersion', scope, revision, namespace, key}) as number | null
  }

  async snapshot(scope: StateScope, selection: StateSelection): Promise<StateRows> {
    this.bound('keys' in selection ? selection.keys.length : selection.limit)
    const page = await this.#submit({operation: 'snapshot', scope, selection}) as RawStatePage
    return decodeState(page, this.limits.valueBytes)
  }
}
