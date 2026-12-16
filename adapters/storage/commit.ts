import {Content} from '../../runtime/memory/content.ts'
import {inlineThreshold, decodeJsonBlob, digestToBytes, encodeJsonBlob} from './blob-codec.ts'
import {queryParameters, statements, type Queries} from './query-parameters.ts'
import {advanceNamespace} from './acceptance.ts'
import {eventPayload, eventSequence, journalHead, lineage, retainedBlob, retainedReceipt, stateHead, stateQuery} from './journal-query.ts'
import {writeHead} from './session-meta.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import {CommitRefused, checkWriteEntries, type Commit, type StoreLimits} from '../../runtime/history/store.ts'

export type StorageCommit = ReturnType<typeof prepareCommit>

// Certification is local to a process. Capture before dispatch and let every
// slot for the same address point to one object, including after structured clone.
export function prepareCommit(commit: Commit, limits: StoreLimits) {
  const input = commit.input
  checkWriteEntries(commit, input, limits.entries)
  const bodies = new Map<string, Content>()
  const retain = (item: Content) => {
    const value = Content.verify(item, limits.valueBytes)
    const existing = bodies.get(value.ref)
    if (existing) return existing
    bodies.set(value.ref, value)
    return value
  }
  for (const value of commit.content) retain(value)
  if (input) retain(input)
  const files = commit.files?.map(({root, handle}) => {
    if (!bodies.has(root)) throw new Error('Retained file is outside the accepted content')
    return {root, handle}
  })
  return {
    runtime: commit.runtime,
    ...(commit.base && {base: commit.base}),
    journal: {...commit.journal},
    request: commit.request,
    durableReceipt: Boolean(commit.durableReceipt),
    digest: commit.digest,
    expected: commit.expected,
    generation: commit.generation,
    claim: commit.claim,
    ...(commit.session && {session: {...commit.session}}),
    input: input === undefined ? undefined : retain(input),
    bodies,
    files,
    states: commit.states.map(({namespace, expected, changes, local}) => ({
      namespace, expected, ...(local && {local}),
      changes: changes.map(({key, version, content}) => ({
        key, version, content: content === null ? null : Content.verify(content, limits.valueBytes),
      })),
    })),
    frames: commit.frames.map(({entity, id, status, deadline, content}) => ({
      entity, id, status, deadline, content: Content.verify(content, limits.valueBytes),
    })),
    ...(commit.events?.length && {events: commit.events}),
  }
}

// PostgreSQL can race another publisher of the same immutable bytes. A
// loser verifies the winning row under a shared lock. SQLite already holds
// the only writer and can avoid encoding an existing object entirely.
function* storeJson(postgres: boolean, ref: string, json: string, byteLimit: number): Queries<number> {
  const sql = statements(postgres)
  const digest = digestToBytes(ref)
  const select = sql`SELECT id,codec,raw_bytes,data FROM blobs WHERE sha256=${digest}`
  if (postgres) select.sql += ' FOR SHARE'
  let existing = postgres ? undefined : (yield select)[0]
  if (!existing) {
    const encoded = encodeJsonBlob(json)
    const [inserted] = yield sql`INSERT INTO blobs(sha256,codec,raw_bytes,data)
      VALUES (${digest},${encoded.codec},${encoded.rawBytes},${encoded.data})
      ON CONFLICT(sha256) DO NOTHING RETURNING id`
    if (inserted) return Number(inserted.id)
    existing = (yield select)[0]
  }
  if (!existing || decodeJsonBlob(Number(existing.codec), existing.data as Uint8Array, Number(existing.raw_bytes), byteLimit) !== json)
    throw new CommitRefused('Stored content identity mismatch')
  return Number(existing.id)
}

function* grantContent(postgres: boolean, bodies: StorageCommit['bodies'], sid: number, revision: number, byteLimit: number) {
  const ids = new Map<string, number>()
  if (!bodies.size) return ids
  for (const [ref, body] of bodies) ids.set(ref, yield* storeJson(postgres, ref, JSON.stringify(body.value), byteLimit))
  // Check visibility once per batch, regardless of the number of operands.
  const {values, bind} = queryParameters(postgres)
  const sql = `${lineage('sid=' + bind(sid))} INSERT INTO session_blobs(sid,blob_id,revision)
    SELECT ${bind(sid)},b.id,${bind(revision)} FROM blobs b WHERE b.id IN (${[...ids.values()].map(bind).join(',')})
      AND NOT EXISTS (${retainedBlob})`
  yield {sql, values}
  return ids
}

type StateLog = {namespace: string; revision: number; keys: string[]}[]

function* changeState(postgres: boolean, commit: StorageCommit, sid: number, revision: number,
  encode: (item: Content) => Queries<{json: string | null; blob: number | null}>): Queries<{log: StateLog; discarded: number[]}> {
  const sql = statements(postgres)
  const log: StateLog = [], discarded = new Set<number>()
  const {runtime} = commit
  // Private keys are serialized by their journal head. Shared namespaces
  // lock in the canonical commit order before reading their CAS predicates.
  for (const {namespace, local, expected, changes} of commit.states) {
    const scope = {runtime, namespace, ...(local && {session: commit.journal.id})}
    let current: number
    if (postgres && !local) {
      const [created] = yield sql`INSERT INTO namespaces(runtime,namespace,revision) VALUES (${runtime},${namespace},1)
        ON CONFLICT DO NOTHING RETURNING revision`
      current = created ? 0 : Number((yield sql`SELECT revision FROM namespaces
        WHERE runtime=${runtime} AND namespace=${namespace} FOR UPDATE`)[0]!.revision)
    } else current = Number((yield stateHead(postgres, scope))[0]?.revision ?? 0)
    const version = advanceNamespace(expected, current)
    const keys = changes.map(change => change.key)
    const actual = new Map((yield stateQuery(postgres, scope, {keys}, true)).map(row => [row.key, Number(row.version)]))
    for (const {key, version: before} of changes) if ((actual.get(key) ?? 0) !== before) throw new CommitRefused('State key version conflict')
    if (!local) yield sql`INSERT INTO namespaces(runtime,namespace,revision) VALUES (${runtime},${namespace},${version})
      ON CONFLICT(runtime,namespace) DO UPDATE SET revision=excluded.revision`
    for (const {key, content} of changes) {
      if (local) {
        yield sql`UPDATE state SET until_revision=${revision} WHERE sid=${sid} AND namespace=${namespace} AND key=${key} AND until_revision=0`
      } else {
        const [old] = yield sql`DELETE FROM state WHERE runtime=${runtime} AND namespace=${namespace} AND key=${key} AND sid IS NULL RETURNING blob_id`
        if (old?.blob_id != null) discarded.add(Number(old.blob_id))
      }
      if (!content) continue
      const {json, blob} = yield* encode(content)
      yield sql`INSERT INTO state(runtime,namespace,key,version,payload,blob_id,sid,revision)
        VALUES (${runtime},${namespace},${key},${version},${json},${blob},${local ? sid : null},${local ? revision : null})`
    }
    log.push({namespace, revision: version, keys})
  }
  return {log, discarded: [...discarded]}
}

// One transaction decides the cut and publishes the head, State, execution
// intervals, events and content grants. The driver joins its physical files
// and collects unreachable bytes in the same transaction.
export function* writeJournal(postgres: boolean, commit: StorageCommit, byteLimit: number): Queries<{
  receipt: Receipt; blobs?: ReadonlyMap<string, number>; discarded?: number[]
}> {
  const current = yield* journalHead(postgres, commit, true)
  const request = commit.request
  if (current) {
    const receipt = yield* retainedReceipt(postgres, current, request, commit.digest)
    if (receipt) return {receipt}
  }
  const sql = statements(postgres)
  const digest = digestToBytes(commit.digest)
  const input = commit.input ? digestToBytes(commit.input.ref) : null
  const {sid, revision, at} = yield* writeHead(postgres, commit, current, digest, input)
  const blobs = yield* grantContent(postgres, commit.bodies, sid, revision, byteLimit)
  function* encode(content: Content) {
    const json = JSON.stringify(content.value)
    if (Buffer.byteLength(json) < inlineThreshold) return {json, blob: null}
    const blob = blobs.get(content.ref) ?? (yield* storeJson(postgres, content.ref, json, byteLimit))
    return {json: null, blob}
  }
  const {log, discarded} = yield* changeState(postgres, commit, sid, revision, encode)
  if (commit.durableReceipt || log.length) yield sql`INSERT INTO receipts(sid,request,revision,digest,input_ref,states)
    VALUES (${sid},${request},${revision},${digest},${input},${log.length ? JSON.stringify(log) : null})`
  for (const {entity, id, status, deadline, content} of commit.frames) {
    yield sql`UPDATE entities SET until_revision=${revision} WHERE sid=${sid} AND entity=${entity} AND id=${id} AND until_revision=0`
    const {json, blob} = yield* encode(content)
    yield sql`INSERT INTO entities(sid,entity,id,revision,status,deadline,payload,blob_id)
      VALUES (${sid},${entity},${id},${revision},${status},${deadline},${json},${blob})`
  }
  if (commit.events?.length) {
    const [last] = yield {sql: eventSequence(postgres), values: [sid]}
    let next = Number(last!.n)
    for (const event of commit.events) {
      const {json, ref} = eventPayload(event, byteLimit)
      const blob = ref ? blobs.get(ref) ?? (yield* storeJson(postgres, ref, json, byteLimit)) : null
      yield sql`INSERT INTO events(sid,ev_id,revision,accepted_at,call_id,thread_id,parent_id,kind,primary_io,published,payload,blob_id)
        VALUES (${sid},${++next},${revision},${at},${event.call},${event.thread},${event.parent},${event.kind},
          ${event.primaryIo ? 1 : 0},${event.published ? 1 : 0},${blob === null ? json : null},${blob})`
    }
  }
  return {receipt: {request, revision, input: commit.input?.ref ?? null}, blobs, discarded}
}
