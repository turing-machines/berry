import type {FilePageRange, PageSink} from '../memory/file.ts'
import {compareNames} from './name.ts'
import type {Content} from '../memory/content.ts'
import type {Receipt} from './receipt.ts'
import type {Value} from '../memory/value.ts'

export type Journal = Readonly<{kind: 'runtime' | 'session'; id: string}>
export type Scope = Readonly<{runtime: string; journal: Journal}>
export type StateScope = Readonly<{runtime: string; namespace: string; session?: string}>
export type Change = Readonly<{key: string; version: number; content: Content | null}>
export type StateWrite = Readonly<{namespace: string; expected: number | null; changes: readonly Change[]; local?: true}>
export function statePredicate({namespace, expected, changes, local}: StateWrite) {
  return {namespace, expected, ...(local && {local}), changes: changes.map(({key, version, content}) => ({key, version, ref: content?.ref ?? null}))}
}

// The live checkpoint and a historical cut select versions of the same entities.
export const frameEntities = Object.freeze(['session', 'thread', 'call', 'port', 'recording'] as const)
export type Frame = Readonly<{entity: (typeof frameEntities)[number]; id: string;
  status: string | null; deadline: number | null; content: Content}>
export type FrameKey = Pick<Frame, 'entity' | 'id'>
export type FrameSelection = Frame['entity'] | readonly FrameKey[]

export function writesSessionCalls(journal: Journal, frames: readonly Frame[]): boolean {
  return journal.kind === 'session' && frames.some(frame => frame.entity === 'call')
}

export function frameCustody(frame: Frame): string | null {
  const value = frame.content.value
  if (frame.entity !== 'session' || !value || typeof value !== 'object' || !('custody' in value)) return null
  if (frame.status !== 'owned' || typeof value.custody !== 'string' || !value.custody) throw new Error('Invalid retained session custody')
  return value.custody
}

export function frameDelegation(frame: Frame | undefined): Readonly<{scope?: string; creator?: string}> {
  if (!frame) return {}
  const body = frame.content.value
  if (frame.entity !== 'session' || !body || typeof body !== 'object' || !('access' in body)) return {}
  const access = body.access
  if (!access || typeof access !== 'object') throw new Error('Invalid session access')
  const scope = 'scope' in access ? access.scope : undefined
  const creator = 'creator' in access ? access.creator : undefined
  if (scope !== undefined && typeof scope !== 'string' || creator !== undefined && typeof creator !== 'string')
    throw new Error('Invalid session delegation')
  return {...(scope && {scope}), ...(creator && {creator})}
}

// Direct session catalog projection owned by the sessions table.
export type SessionMetaUpdate = Readonly<{
  scope?: string | null
  binding?: string | null
  title?: string | null
  status?: string | null
  custody?: string | null
  wakeAt?: number | null
  createdAt?: number
  updatedAt?: number | null
}>

// Append-only semantic history event (UI, CLI, export, search, observation).
export type StoredEventInput = Readonly<{
  kind: string
  call: string
  thread: string
  parent: string | null
  primaryIo?: true
  published?: true
  body: Value
  files?: readonly string[]
}>

export type StoredEventRow = Readonly<{
  eventId: number
  revision: number
  acceptedAt?: number
  // Upper bound of the segment that supplied this row when reading a prefix.
  ceiling?: number
  kind: string
  call: string
  thread: string
  parent: string | null
  primaryIo: boolean
  published: boolean
  body: Value
  files?: readonly string[]
}>

export type EventRange = Readonly<{
  ancestors?: true
  afterEvent?: number
  atEvent?: number
  afterRevision?: number
  throughRevision: number
  descending: boolean
  limit: number
  kinds?: readonly string[]
  primaryPortsOnly?: true
  publishedOnly?: true
}>

export type EventPage = Readonly<{
  events: readonly StoredEventRow[]
  more: boolean
}>

export const sessionSorts = ['created', 'updated'] as const
export type SessionSort = typeof sessionSorts[number]
export type SessionPosition = Readonly<{id: string; time: number}>
export type SessionFilter = Readonly<{scope: string; sort?: SessionSort; after?: SessionPosition; since?: number; status?: string; idPrefix?: string; bindings?: readonly string[]}>
export function sessionPosition(session: Pick<JournalHead, 'id' | 'createdAt' | 'updatedAt'>, sort: SessionSort = 'created'): SessionPosition {
  return {id: session.id, time: sort === 'created' ? session.createdAt : session.updatedAt ?? -1}
}
export function compareSessions(a: SessionPosition, b: SessionPosition): number {
  return b.time - a.time || compareNames(b.id, a.id)
}

export type JournalHead = Readonly<{id: string; createdAt: number; updatedAt: number | null; revision: number; generation: number; status: string; binding?: string; title?: string}>
export type OwnedSession = Pick<JournalHead, 'id' | 'generation' | 'revision'>
export type JournalPage = Readonly<{items: readonly JournalHead[]; more: boolean}>

// The writer pins this immutable predecessor when accepting the first change.
export type BranchBase = Readonly<{
  session: string
  revision: number
}>

export type Write = Readonly<{
  base?: BranchBase
  request: string
  durableReceipt?: boolean
  expected: number | null
  generation: number
  claim: boolean
  session?: SessionMetaUpdate
  input?: Content
  states: readonly StateWrite[]
  frames: readonly Frame[]
  events?: readonly StoredEventInput[]
  content: readonly Content[]
  files?: readonly StagedFile[]
}>
export type Commit = Scope & Write & Readonly<{digest: string}>

export function checkWriteEntries(write: Pick<Write, 'states' | 'frames' | 'content' | 'events'>, input: Content | undefined, maximum: number): void {
  const changes = write.states.reduce((count, state) => count + state.changes.length, 0)
  checkEntryCount(changes + write.frames.length + write.content.length + (write.events?.length ?? 0) + Number(input !== undefined), maximum, true)
}

export type StateSelection = Readonly<{keys: readonly string[]}> | Readonly<{after: string | null; limit: number}>
export type StateRow = Readonly<{key: string; version: number; content: Content}>
export type Entry = StateRow | Readonly<{key: string; version: 0; content: null}>
export type StateRows = Readonly<{revision: number; entries: readonly StateRow[]}>
export function stateLimit(selection: StateSelection): number {return 'keys' in selection ? selection.keys.length : selection.limit}
// A historical read may jump directly to an entity's next committed change.
export type CheckpointFrame = Frame & Readonly<{untilRevision?: number}>
export type Checkpoint = Readonly<{updatedAt?: number; sessionStatus?: string; revision: number; generation: number; frames: readonly CheckpointFrame[]}>

type StagedFile = Readonly<{handle: string; root: string}>
export type FileStorage = Readonly<{
  stage(scope: Scope): Promise<PageSink>
  page(scope: Scope, root: string, range: FilePageRange): Promise<Uint8Array>
}>

export type Wake = Readonly<{session: string; revision: number; generation: number; deadline: number}>
export type WakeCursor = Readonly<{runtime: string; at: number; deadline: number; session: string}>
export type WakePage = Readonly<{entries: readonly Wake[]; next: WakeCursor | null}>
export type StoreLimits = Readonly<{valueBytes: number; entries: number}>
export function checkEntryCount(count: number, maximum: number, empty = false): void {
  if (!Number.isSafeInteger(count) || count < (empty ? 0 : 1) || count > maximum) throw new Error('History entry limit exceeded')
}

// Only positive rollback/non-admission evidence permits this error. Any other
// rejected commit retains its identity until its original receipt is resolved.
export class CommitRefused extends Error {}

// The command was refused before acceptance. Releasing an occupied resource
// can admit the same command without changing its identity or payload.
export class CapacityExhausted extends CommitRefused {}

export interface Store {
  readonly limits: StoreLimits
  readonly files?: FileStorage
  release(scope: Scope, expected: number, owner: string | null): Promise<void>
  commit(commit: Commit): Promise<Receipt>
  receipt(scope: Scope, request: string): Promise<Receipt | null>
  admissionReceipt(scope: Scope): Promise<Receipt | null>
  stateVersion(scope: Scope, revision: number, namespace: string, key: string): Promise<number | null>
  checkpoint(scope: Scope, limit: number, selection?: FrameSelection, after?: FrameKey | null, at?: number): Promise<Checkpoint>
  events(scope: Scope, range: EventRange): Promise<EventPage>
  sessions(runtime: string, filter: SessionFilter, limit: number): Promise<JournalPage>
  owned(runtime: string, after: string, limit: number, custody: string): Promise<readonly OwnedSession[]>
  pending(runtime: string, at: number, after: WakeCursor | null, limit: number): Promise<WakePage>
  // Return each matching body held by this journal once, in any order.
  content(scope: Scope, refs: readonly string[]): Promise<readonly Content[]>
  snapshot(scope: StateScope, selection: StateSelection): Promise<StateRows>
}
