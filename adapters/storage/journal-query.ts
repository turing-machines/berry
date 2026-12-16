import {HistoryExpired} from '../../runtime/history/history-expired.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import type {Scope} from '../../runtime/history/store.ts'
import {Content} from '../../runtime/memory/content.ts'
import {bytesToDigest, decodeRowJson, inlineThreshold} from './blob-codec.ts'
import {CommitRefused, type EventPage, type StoredEventInput, frameEntities, stateLimit, type BranchBase, type EventRange, type FrameSelection, type FrameKey, type StateScope, type StateSelection} from '../../runtime/history/store.ts'
import {queryParameters, statements, type Queries, type Row} from './query-parameters.ts'

type Bind = ReturnType<typeof queryParameters>['bind']

const storedFrameEntities = frameEntities.map(entity => "'" + entity + "'").join(',')

// Check expiry after looking for a live head. If a delete holds the row
// lock, a new writer must see the tombstone when that lock is released.
export function* journalHead(postgres: boolean, {runtime, journal}: Scope, lock = false): Queries<Row | undefined> {
  const sql = statements(postgres)
  const head = sql`SELECT sid,base_sid,revision,generation,recorded_from,updated_at,status,last_request,last_digest,last_input
    FROM sessions WHERE runtime=${runtime} AND kind=${journal.kind} AND journal=${journal.id}`
  if (postgres && lock) head.sql += ' FOR UPDATE'
  const [row] = yield head
  if (!row && journal.kind === 'session') {
    const [expired] = yield sql`SELECT scope FROM expired_sessions WHERE runtime=${runtime} AND journal=${journal.id}`
    if (expired) throw new HistoryExpired(typeof expired.scope === 'string' ? expired.scope : undefined)
  }
  return row
}

export function* retainedReceipt(postgres: boolean, head: Row, request?: string, digest?: string): Queries<Receipt | null> {
  const sql = statements(postgres), sid = Number(head.sid)
  const row = request !== undefined && head.last_request === request && head.last_digest
    ? {request, revision: head.revision, digest: head.last_digest, input_ref: head.last_input}
    : (yield request === undefined
      ? sql`SELECT request,revision,digest,input_ref FROM receipts WHERE sid=${sid} ORDER BY revision LIMIT 1`
      : sql`SELECT request,revision,digest,input_ref FROM receipts WHERE sid=${sid} AND request=${request}`)[0]
  if (!row) return null
  if (digest && bytesToDigest(row.digest as Uint8Array) !== digest) throw new CommitRefused('Request identity has a different payload')
  return {request: String(row.request), revision: Number(row.revision),
    input: row.input_ref == null ? null : bytesToDigest(row.input_ref as Uint8Array)}
}

export function* journalReceipt(postgres: boolean, scope: Scope, request?: string): Queries<Receipt | null> {
  const head = yield* journalHead(postgres, scope)
  return head ? yield* retainedReceipt(postgres, head, request) : null
}

export function* stateVersion(postgres: boolean, scope: Scope, revision: number, namespace: string, key: string): Queries<number | null> {
  const head = yield* journalHead(postgres, scope)
  if (!head) return null
  const sql = statements(postgres)
  const [record] = yield sql`SELECT states FROM receipts WHERE sid=${Number(head.sid)} AND revision=${revision}`
  if (typeof record?.states !== 'string') return null
  const log = JSON.parse(record.states) as {namespace: string; revision: number; keys: string[]}[]
  return log.find(item => item.namespace === namespace && item.keys.includes(key))?.revision ?? null
}

// Edges always move to strictly earlier segments in the same runtime.
// Counting the private intervals counts a retained prefix exactly once.
export function inventoryQueries(postgres: boolean) {
  const id = postgres ? '$1' : '?'
  const checks = [
    [`SELECT 1 FROM sessions s LEFT JOIN sessions p ON p.sid=s.base_sid WHERE s.runtime=${id} AND (
      s.kind NOT IN ('runtime','session','prefix') OR s.revision<1 OR s.generation<0 OR s.recorded_from<1 OR s.recorded_from>s.revision
      OR (s.base_sid IS NOT NULL AND (s.kind='runtime' OR p.kind='runtime' OR p.sid IS NULL OR p.runtime<>s.runtime
        OR s.recorded_from-1 NOT BETWEEN p.recorded_from AND p.revision))
      OR (s.kind='prefix' AND (s.scope IS NOT NULL OR s.revision<>coalesce(
        (SELECT max(c.recorded_from)-1 FROM sessions c WHERE c.base_sid=s.sid),0)))
    ) LIMIT 1`, 'Invalid session record'],
    [`SELECT 1 FROM entities e JOIN sessions s USING(sid) WHERE s.runtime=${id} AND
      (s.kind NOT IN ('session','prefix') OR e.entity NOT IN (${storedFrameEntities})
        OR e.revision NOT BETWEEN s.recorded_from AND s.revision OR (e.until_revision<>0 AND e.until_revision<=e.revision)) LIMIT 1`, 'Invalid execution entity'],
    [`SELECT 1 FROM state s LEFT JOIN namespaces n USING(runtime,namespace)
      WHERE s.runtime=${id} AND s.sid IS NULL AND (n.revision IS NULL OR s.version>n.revision) LIMIT 1`, 'State exceeds namespace revision'],
    [`SELECT 1 FROM state s LEFT JOIN sessions j USING(sid)
      WHERE s.runtime=${id} AND s.sid IS NOT NULL AND (j.sid IS NULL OR j.runtime<>s.runtime OR j.kind='runtime'
        OR s.revision IS NULL OR s.revision NOT BETWEEN j.recorded_from AND j.revision
        OR (s.until_revision<>0 AND s.until_revision<=s.revision)) LIMIT 1`, 'Invalid private State revision'],
  ] as const
  const counts = `SELECT count(CASE WHEN kind<>'prefix' THEN 1 END) AS journals,
    coalesce(sum(CASE WHEN base_sid IS NULL THEN revision ELSE revision-recorded_from+1 END),0) AS records
    FROM sessions WHERE runtime=${id}`
  return {checks, counts}
}

// A segment has exactly one predecessor. Its first revision fixes the upper
// bound of that predecessor forever. Only the starting segment must be live.
export function lineage(anchor: string, until?: string) {
  return `WITH RECURSIVE lineage(sid,base_sid,recorded_from,ceiling,runtime) AS (
    SELECT sid,base_sid,recorded_from,revision,runtime FROM sessions WHERE ${anchor}
    UNION ALL
    SELECT p.sid,p.base_sid,p.recorded_from,c.recorded_from-1,p.runtime
    FROM sessions p JOIN lineage c ON p.sid=c.base_sid AND p.runtime=c.runtime
      AND c.recorded_from-1 BETWEEN p.recorded_from AND p.revision${until ? ' AND c.recorded_from>' + until : ''}
  )`
}

export function linkParent(postgres: boolean, runtime: string, scope: string | null | undefined, base: BranchBase) {
  if (!scope) throw new CommitRefused('A branch requires a scoped admission')
  const {values, bind} = queryParameters(postgres)
  const sql = `SELECT p.sid FROM sessions s JOIN entities e USING(sid)
    JOIN sessions p ON p.sid=(
      ${lineage('sid=s.sid', bind(base.revision))} SELECT sid FROM lineage WHERE ${bind(base.revision)} BETWEEN recorded_from AND ceiling)
    WHERE s.runtime=${bind(runtime)} AND s.kind='session' AND s.journal=${bind(base.session)} AND s.scope=${bind(scope)}
      AND e.entity='session' AND e.id=s.journal AND e.until_revision=0 AND e.status<>'deleting'
      ${postgres ? 'FOR SHARE OF s' : ''}`
  return {sql, values}
}

function interval(alias: string, bind: Bind, at?: number) {
  return at === undefined ? alias + '.until_revision=0'
    : `${alias}.revision<=${bind(at)} AND (${alias}.until_revision=0 OR ${alias}.until_revision>${bind(at)})`
}

// Each stored checkpoint page belongs to one segment. Execution owns
// interpreting its frames and overlays the changed objects on the prefix.
export function checkpointQuery(postgres: boolean, head: Row,
  limit: number, selection?: FrameSelection, after?: FrameKey | null, at?: number) {
  if (at !== undefined && (at > Number(head.revision) || at < Number(head.recorded_from) && head.base_sid == null))
    throw new CommitRefused('Historical checkpoint is unavailable')
  const {values, bind} = queryParameters(postgres)
  const parent = at !== undefined && at < Number(head.recorded_from)
  const sid = bind(Number(head.sid))
  const prefix = parent ? lineage('sid=' + sid, bind(at)) : ''
  const segment = parent ? `JOIN lineage l ON l.sid=e.sid AND ${bind(at)} BETWEEN l.recorded_from AND l.ceiling` : ''
  const where = [...(parent ? [] : ['e.sid=' + sid]), interval('e', bind, at)]
  if (selection && typeof selection !== 'string') {
    const keys = selection.map(key => `(${bind(key.entity)},${bind(key.id)})`)
    where.push(`(e.entity,e.id) IN (${keys.join(',')})`)
  } else {
    if (selection) where.push('e.entity=' + bind(selection))
    if (after) where.push(`(e.entity,e.id)>(${bind(after.entity)},${bind(after.id)})`)
  }
  const sql = `${prefix} SELECT e.entity,e.id,e.status,e.deadline,
      ${parent ? 'CASE WHEN e.until_revision<=l.ceiling THEN e.until_revision END' : 'e.until_revision'} AS until_revision,
      e.payload,b.codec,b.raw_bytes,b.data
    FROM entities e ${segment} LEFT JOIN blobs b ON b.id=e.blob_id
    WHERE ${where.join(' AND ')} ORDER BY e.entity,e.id LIMIT ${bind(after === undefined ? limit + 1 : limit)}`
  return {sql, values}
}

export function versionEnd(row: Row, at?: number) {
  const untilRevision = Number(row.until_revision)
  return at !== undefined && untilRevision > at ? {untilRevision} : {}
}

// Numbers continue after the shared prefix. Once a branch publishes its
// first event the local index alone supplies the high water mark.
export function eventSequence(postgres: boolean) {
  return `SELECT coalesce((SELECT max(ev_id) FROM events WHERE sid=head.sid),
    (${lineage('sid=head.sid')}
      SELECT max((SELECT max(ev_id) FROM events WHERE sid=l.sid AND revision<=l.ceiling)) FROM lineage l), 0)
    AS n FROM sessions head WHERE head.sid=${postgres ? '$1' : '?'}`
}

export function eventQuery(postgres: boolean, sid: number, range: EventRange) {
  const {values, bind} = queryParameters(postgres)
  const owner = bind(sid)
  const prefix = range.ancestors ? lineage('sid=' + owner) : ''
  const within = range.ancestors ? 'JOIN lineage l ON l.sid=e.sid AND e.revision<=l.ceiling' : ''
  const conditions = range.ancestors ? [] : ['e.sid=' + owner]
  conditions.push('e.revision<=' + bind(range.throughRevision))
  if (range.atEvent !== undefined) conditions.push('e.ev_id=' + bind(range.atEvent))
  else if (range.afterEvent !== undefined) conditions.push('e.ev_id' + (range.descending ? '<' : '>') + bind(range.afterEvent))
  if (range.afterRevision !== undefined) conditions.push('e.revision>' + bind(range.afterRevision))
  if (range.publishedOnly) conditions.push('e.published')
  if (range.kinds?.length) conditions.push(`e.kind IN (${range.kinds.map(bind).join(',')})`)
  if (range.primaryPortsOnly) conditions.push("(e.kind NOT IN ('io.input','io.output') OR e.primary_io)")
  const sql = `${prefix} SELECT e.ev_id,e.revision,e.accepted_at,${range.ancestors ? 'l.ceiling' : 'NULL'} AS ceiling,e.call_id,e.thread_id,e.parent_id,e.kind,e.primary_io,e.published,
      e.payload,b.codec,b.raw_bytes,b.data
    FROM events e ${within} LEFT JOIN blobs b ON b.id=e.blob_id
    WHERE ${conditions.join(' AND ')} ORDER BY e.ev_id ${range.descending ? 'DESC' : 'ASC'} LIMIT ${bind(range.limit + 1)}`
  return {sql, values}
}

export function eventPayload(event: StoredEventInput, byteLimit: number) {
  const value = event.files?.length ? {__event: event.body, __files: event.files} : event.body
  const json = JSON.stringify(value)
  return {json, ref: Buffer.byteLength(json) < inlineThreshold ? null : new Content(value, byteLimit).ref}
}

export function eventPage(rows: readonly Row[], limit: number, byteLimit: number): EventPage {
  const more = rows.length > limit
  const events = (more ? rows.slice(0, limit) : rows).map(row => {
    const parsed = JSON.parse(decodeRowJson(row, byteLimit))
    const wrapped = parsed !== null && typeof parsed === 'object' && '__event' in parsed && Array.isArray(parsed.__files)
    return {
      eventId: Number(row.ev_id), revision: Number(row.revision),
      ...(row.ceiling != null && {ceiling: Number(row.ceiling)}),
      ...(row.accepted_at != null && {acceptedAt: Number(row.accepted_at)}),
      kind: String(row.kind), call: String(row.call_id), thread: String(row.thread_id),
      parent: row.parent_id === null ? null : String(row.parent_id),
      primaryIo: !!row.primary_io, published: !!row.published,
      body: wrapped ? parsed.__event : parsed,
      ...(wrapped && {files: parsed.__files}),
    }
  })
  return {events, more}
}

// A digest is visible only if the journal acquired it before the cut.
export const retainedBlob = 'SELECT 1 FROM lineage l JOIN session_blobs sb ON sb.sid=l.sid AND sb.revision<=l.ceiling WHERE sb.blob_id=b.id'

function stateOwner(scope: StateScope, bind: Bind) {
  return scope.session === undefined ? '' : lineage(`runtime=${bind(scope.runtime)} AND kind='session' AND journal=${bind(scope.session)}`)
}

export function stateHead(postgres: boolean, scope: StateScope) {
  const {values, bind} = queryParameters(postgres)
  const sql = scope.session === undefined ? `SELECT revision FROM namespaces WHERE runtime=${bind(scope.runtime)} AND namespace=${bind(scope.namespace)}`
    : `${stateOwner(scope, bind)} SELECT max((SELECT s.version FROM state s
      WHERE s.sid=l.sid AND s.namespace=${bind(scope.namespace)} AND s.revision<=l.ceiling
      ORDER BY s.version DESC LIMIT 1)) AS revision FROM lineage l`
  return {sql, values}
}

// Private State has no tombstone operation. Its newest visible key and
// highest visible version therefore also define the CAS precondition.
export function stateQuery(postgres: boolean, scope: StateScope, selection: StateSelection, versionsOnly = false) {
  const {values, bind} = queryParameters(postgres)
  const prefix = stateOwner(scope, bind)
  const owner = prefix ? 's.sid=l.sid AND s.revision<=l.ceiling AND (s.until_revision=0 OR s.until_revision>l.ceiling)'
    : 's.sid IS NULL AND s.runtime=' + bind(scope.runtime)
  const namespace = bind(scope.namespace)
  const keys = 'keys' in selection ? `s.key IN (${selection.keys.map(bind).join(',')})` : 's.key>' + bind(selection.after ?? '')
  const columns = versionsOnly ? 's.key,s.version' : 's.key,s.version,s.payload,s.blob_id'
  const source = `SELECT ${columns}${prefix ? ',row_number() OVER (PARTITION BY s.key ORDER BY s.version DESC) AS priority' : ''}
    FROM state s${prefix ? ' JOIN lineage l ON s.sid=l.sid' : ''}
    WHERE ${owner} AND s.namespace=${namespace} AND ${keys}`
  const sql = `${prefix} SELECT s.key,s.version${versionsOnly ? '' : ',s.payload,b.codec,b.raw_bytes,b.data'} FROM (${source}) s
    ${versionsOnly ? '' : 'LEFT JOIN blobs b ON b.id=s.blob_id'}
    ${prefix ? 'WHERE s.priority=1' : ''} ORDER BY s.key LIMIT ${bind(stateLimit(selection))}`
  return {sql, values}
}
