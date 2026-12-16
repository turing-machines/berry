import {setImmediate} from 'node:timers/promises'
import {Content} from '../../runtime/memory/content.ts'
import {isDigest} from '../../runtime/memory/reference.ts'
import type {Checkpoint, EventPage, EventRange, FrameKey, FrameSelection, Scope, StateRows, StateScope, StateSelection} from '../../runtime/history/store.ts'
import {storedContent} from './acceptance.ts'
import {bytesToDigest, decodeRowJson, digestToBytes} from './blob-codec.ts'
import {queryParameters, type Queries} from './query-parameters.ts'
import {checkpointQuery, eventPage, eventQuery, journalHead, lineage, retainedBlob, stateHead, stateQuery, versionEnd} from './journal-query.ts'

// Keep the unparsed representation across the SQLite worker boundary. Both
// stores certify Content where object identity and immutable values are used.
export type RawCheckpoint = Omit<Checkpoint, 'frames'> & Readonly<{
  frames: readonly Readonly<Omit<Checkpoint['frames'][number], 'content'> & {json: string}>[]
}>
export type RawStatePage = Readonly<{
  revision: number
  rows: readonly Readonly<{key: string; version: number; json: string}>[]
}>
export type RawContent = Readonly<{ref: string; json: string}>

export function* checkpointPage(postgres: boolean, scope: Scope, byteLimit: number, limit: number,
  selection?: FrameSelection, after?: FrameKey | null, at?: number): Queries<RawCheckpoint> {
  const head = yield* journalHead(postgres, scope)
  if (!head) return {revision: 0, generation: 0, frames: []}
  const rows = yield checkpointQuery(postgres, head, limit, selection, after, at)
  if (rows.length > limit) throw new Error('Checkpoint exceeds entry limit')
  return {
    revision: at ?? Number(head.revision),
    generation: at === undefined ? Number(head.generation) : 0,
    ...(at === undefined && head.updated_at != null && {updatedAt: Number(head.updated_at)}),
    ...(at === undefined && typeof head.status === 'string' && {sessionStatus: head.status}),
    frames: rows.map(row => ({
      ...versionEnd(row, at), entity: row.entity as FrameKey['entity'], id: String(row.id),
      status: row.status == null ? null : String(row.status), deadline: row.deadline == null ? null : Number(row.deadline),
      json: decodeRowJson(row, byteLimit),
    })),
  }
}

export function decodeCheckpoint(page: RawCheckpoint, byteLimit: number): Checkpoint {
  return {...page, frames: page.frames.map(({json, ...frame}) => ({...frame, content: new Content(JSON.parse(json), byteLimit)}))}
}

export function* events(postgres: boolean, scope: Scope, byteLimit: number, range: EventRange): Queries<EventPage> {
  const head = yield* journalHead(postgres, scope)
  if (!head) return {events: [], more: false}
  const rows = yield eventQuery(postgres, Number(head.sid), range)
  return eventPage(rows, range.limit, byteLimit)
}

export function* statePage(postgres: boolean, scope: StateScope, byteLimit: number, selection: StateSelection): Queries<RawStatePage> {
  const [head] = yield stateHead(postgres, scope)
  const rows = yield stateQuery(postgres, scope, selection)
  return {revision: Number(head?.revision ?? 0),
    rows: rows.map(row => ({key: String(row.key), version: Number(row.version), json: decodeRowJson(row, byteLimit)}))}
}

export function decodeState(page: RawStatePage, byteLimit: number): StateRows {
  return {revision: page.revision, entries: page.rows.map(({json, ...entry}) => ({...entry, content: new Content(JSON.parse(json), byteLimit)}))}
}

export function* contentPage(postgres: boolean, {runtime, journal}: Scope, byteLimit: number, refs: readonly string[]): Queries<readonly RawContent[]> {
  const valid = refs.filter(isDigest)
  if (!valid.length) return []
  const {values, bind} = queryParameters(postgres)
  const source = lineage(`runtime=${bind(runtime)} AND kind=${bind(journal.kind)} AND journal=${bind(journal.id)}`)
  const ids = valid.map(ref => bind(digestToBytes(ref)))
  const sql = `${source} SELECT b.sha256,b.codec,b.raw_bytes,b.data FROM blobs b
    WHERE b.sha256 IN (${ids.join(',')}) AND EXISTS (${retainedBlob})`
  const rows = yield {sql, values}
  return rows.map(row => ({ref: bytesToDigest(row.sha256 as Uint8Array), json: decodeRowJson(row, byteLimit)}))
}

export async function decodeContent(rows: readonly RawContent[], byteLimit: number) {
  const contents: Content[] = []
  let bytes = 0
  for (const row of rows) {
    // One page can hold thousands of large values. Yield between value budgets.
    if (bytes && bytes + Buffer.byteLength(row.json) > byteLimit) {
      await setImmediate()
      bytes = 0
    }
    const content = storedContent(row.ref, row.json, byteLimit)
    contents.push(content)
    bytes += content.bytes
  }
  return contents
}
