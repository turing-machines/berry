import {releaseSegments} from './release-segments.ts'
import {wakeQuery, wakePage} from './wake-query.ts'
import {volumeRuntime} from './sqlite-runtime.ts'
import {FileIntegrity} from './file-integrity.ts'
import {catalogQuery, catalogPage, expireSessionQuery} from './session-query.ts'
import {durableSync, openDatabase} from './sqlite-database.ts'
import {type DatabaseSync, type StatementSync, type SQLInputValue, type SQLOutputValue} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {sliceFilePage, type FilePageRange} from '../../runtime/memory/file.ts'
import {FileUpload} from './file-upload.ts'
import {parentPort, workerData} from 'node:worker_threads'
import {HistoryExpired} from '../../runtime/history/history-expired.ts'
import {CommitRefused, type Scope} from '../../runtime/history/store.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import type {Options} from './sqlite.ts'
import type {Reply, Request, Result} from './sqlite-client.ts'
import {journalReceipt, lineage, retainedBlob, stateVersion} from './journal-query.ts'
import {checkpointPage, contentPage, events, statePage} from './records.ts'
import {prepareSchema} from './sqlite-schema.ts'
import {writeJournal, type StorageCommit} from './commit.ts'
import type {Queries} from './query-parameters.ts'
import {blobCodec, bytesToDigest, digestToBytes} from './blob-codec.ts'
import {inspectInventory, requireCheckpointedFile} from './sqlite-inspection.ts'

const {path, options} = workerData as {path: string; options: Options}
const port = parentPort!
let database: DatabaseSync
let incrementalVacuum = false
const statements = new Map<string, StatementSync>()
const expireSession = expireSessionQuery(false)

function statement(sql: string): StatementSync {
  let prepared = statements.get(sql)
  if (!prepared) {prepared = database.prepare(sql); statements.set(sql, prepared)}
  return prepared
}

function rows(sql: string, ...parameters: SQLInputValue[]): {readonly [key: string]: SQLOutputValue}[] {
  return statement(sql).all(...parameters)
}
function run(sql: string, ...parameters: SQLInputValue[]) {
  return statement(sql).run(...parameters).changes
}
function expired(scope: Scope) {
  if (scope.journal.kind === 'session') return rows('SELECT scope FROM expired_sessions WHERE runtime=? AND journal=?', scope.runtime, scope.journal.id)[0]
}
function upsertBinaryChunk(digest: string, bytes: Uint8Array): number {
  const sha = digestToBytes(digest)
  const existing = statement('SELECT id, codec, data FROM blobs WHERE sha256=?').get(sha)
  if (existing) {
    const data = existing.data as Uint8Array
    if (Number(existing.codec) !== blobCodec.binary || data.byteLength !== bytes.byteLength || Buffer.compare(data, bytes) !== 0) {
      throw new CommitRefused('Stored chunk differs from its immutable content')
    }
    return Number(existing.id)
  }
  const info = statement('INSERT INTO blobs(sha256, codec, raw_bytes, data) VALUES (?, ?, ?, ?)').run(sha, blobCodec.binary, bytes.byteLength, bytes)
  return Number(info.lastInsertRowid)
}

function executeQueries<T>(queries: Queries<T>): T {
  let step = queries.next()
  while (!step.done) {
    const {sql, values} = step.value
    step = queries.next(rows(sql, ...values))
  }
  return step.value
}

const staged = new Map<string, FileUpload>()
const discardPages = 4

function openFile(scope: Scope) {
  if (options.readOnly || staged.size >= options.pending) throw new CommitRefused('File staging unavailable')
  const handle = randomUUID()
  staged.set(handle, new FileUpload(scope))
  return handle
}

function stageFile(request: Extract<Request, {operation: 'stageFile'}>) {
  const {handle, bytes, index} = request, upload = staged.get(handle)
  if (!upload) throw new CommitRefused('Verified file upload is unavailable')
  const digest = upload.append(index, bytes)
  try {
    database.exec('BEGIN IMMEDIATE')
    const chunkId = upsertBinaryChunk(digest, bytes)
    run('INSERT INTO staged_chunks(handle, ordinal, chunk_id) VALUES (?, ?, ?)', handle, index, chunkId)
    database.exec('COMMIT')
  } catch (error) {upload.discard(); if (database.isTransaction) database.exec('ROLLBACK'); throw error}
  return null
}

function deleteUnreferencedBlobs(candidatesSql: string, ...params: SQLInputValue[]) {
  run(`DELETE FROM blobs WHERE id IN ${candidatesSql}
    AND NOT EXISTS (SELECT 1 FROM session_blobs WHERE blob_id=blobs.id)
    AND NOT EXISTS (SELECT 1 FROM entities WHERE blob_id=blobs.id)
    AND NOT EXISTS (SELECT 1 FROM events WHERE blob_id=blobs.id)
    AND NOT EXISTS (SELECT 1 FROM state WHERE blob_id=blobs.id)
    AND NOT EXISTS (SELECT 1 FROM file_pages WHERE chunk_id=blobs.id)
    AND NOT EXISTS (SELECT 1 FROM staged_chunks WHERE chunk_id=blobs.id)`, ...params)
}

function discardFile(handle: string) {
  const current = staged.get(handle)
  if (!current) return false
  current.discard()
  const held = rows('SELECT ordinal, chunk_id FROM staged_chunks WHERE handle=? ORDER BY ordinal LIMIT ?', handle, discardPages + 1)
  const more = held.length > discardPages
  if (more) held.pop()
  if (held.length) {
    database.exec('BEGIN IMMEDIATE')
    try {
      run('DELETE FROM staged_chunks WHERE handle=? AND ordinal<=?', handle, held.at(-1)!.ordinal!)
      deleteUnreferencedBlobs('(' + held.map(() => '?').join(',') + ')', ...held.map(row => row.chunk_id!))
      database.exec('COMMIT')
    } catch (error) {if (database.isTransaction) database.exec('ROLLBACK'); throw error}
  }
  if (!more) staged.delete(handle)
  return more
}

function publishFiles(proposal: StorageCommit, blobIds: ReadonlyMap<string, number>) {
  for (const file of proposal.files ?? []) {
    const value = proposal.bodies.get(file.root)
    const upload = staged.get(file.handle)
    if (!upload) throw new CommitRefused('Verified file upload is unavailable')
    const manifest = upload.seal(proposal, value)
    const digest = digestToBytes(manifest.sha256)
    const existing = rows('SELECT bytes FROM file_assets WHERE digest=?', digest)[0]
    if (existing) {
      if (Number(existing.bytes) !== manifest.bytes || rows(`SELECT 1 FROM staged_chunks s LEFT JOIN file_pages p
        ON p.digest=? AND p.ordinal=s.ordinal WHERE s.handle=? AND p.chunk_id IS NOT s.chunk_id LIMIT 1`,
      digest, file.handle).length) throw new CommitRefused('Stored file differs from its immutable content')
    } else {
      run('INSERT INTO file_assets(digest, bytes) VALUES (?, ?)', digest, manifest.bytes)
      run('INSERT INTO file_pages(digest, ordinal, chunk_id) SELECT ?, ordinal, chunk_id FROM staged_chunks WHERE handle=?', digest, file.handle)
    }
    const rootBlobId = blobIds.get(file.root)!
    run('INSERT INTO file_roots(blob_id, digest) VALUES (?, ?) ON CONFLICT DO NOTHING', rootBlobId, digest)
    run('DELETE FROM staged_chunks WHERE handle=?', file.handle)
  }
}

function filePage(scope: Scope, root: string, range: FilePageRange) {
  const sha = digestToBytes(root)
  const row = rows(`${lineage('runtime=? AND kind=? AND journal=?')} SELECT ch.sha256,ch.data FROM blobs b
    JOIN file_roots fr ON fr.blob_id=b.id
    JOIN file_pages fp ON fp.digest=fr.digest AND fp.ordinal=?
    JOIN blobs ch ON ch.id=fp.chunk_id
    WHERE b.sha256=? AND ch.codec=? AND ch.raw_bytes=? AND EXISTS (${retainedBlob})`,
  scope.runtime, scope.journal.kind, scope.journal.id, range.index, sha, blobCodec.binary, range.size)[0]
  if (!(row?.data instanceof Uint8Array) || FileIntegrity.pageDigest(row.data) !== bytesToDigest(row.sha256 as Uint8Array)) {
    throw new Error('Retained file page is unavailable')
  }
  if (range.offset === 0 && range.length === row.data.length && range.length === row.data.buffer.byteLength) return row.data
  return sliceFilePage(row.data, range)
}

function commit(proposal: StorageCommit): Receipt {
  const {receipt, blobs, discarded} = executeQueries(writeJournal(false, proposal, options.valueBytes))
  if (blobs) publishFiles(proposal, blobs)
  if (discarded?.length) deleteUnreferencedBlobs('(' + discarded.map(() => '?').join(',') + ')', ...discarded)
  return receipt
}

function read<T>(queries: Queries<T>): T {
  database.exec('BEGIN')
  try {return executeQueries(queries)} finally {database.exec('ROLLBACK')}
}

function release(scope: Scope, expected: number, owner: string | null): null {
  if (scope.journal.kind !== 'session') throw new CommitRefused('Only session history can expire')
  const keys = [scope.runtime, scope.journal.kind, scope.journal.id]
  let released = false
  database.exec('BEGIN IMMEDIATE')
  try {
    if (run(expireSession, ...keys, expected, owner)) {
      released = true
      const session = statement('SELECT sid FROM sessions WHERE runtime=? AND kind=? AND journal=?').get(...keys)
      if (session) {
        const sid = Number(session.sid)
        database.exec('CREATE TEMP TABLE discarded(id INTEGER PRIMARY KEY); CREATE TEMP TABLE assets_to_check(digest BLOB PRIMARY KEY)')
        executeQueries(releaseSegments(false, sid))
        const assets = run('INSERT OR IGNORE INTO assets_to_check SELECT DISTINCT digest FROM file_roots WHERE blob_id IN discarded')
        deleteUnreferencedBlobs('discarded')
        if (assets && run('DELETE FROM assets_to_check WHERE EXISTS (SELECT 1 FROM file_roots f WHERE f.digest=assets_to_check.digest)') < assets) {
          database.exec('CREATE TEMP TABLE chunks_to_check(id INTEGER PRIMARY KEY)')
          run('INSERT OR IGNORE INTO chunks_to_check SELECT DISTINCT chunk_id FROM file_pages WHERE digest IN assets_to_check')
          run('DELETE FROM file_assets WHERE digest IN assets_to_check')
          deleteUnreferencedBlobs('chunks_to_check')
          database.exec('DROP TABLE chunks_to_check')
        }
        database.exec('DROP TABLE discarded; DROP TABLE assets_to_check')
      }
    } else if (expired(scope)?.scope !== owner) throw new CommitRefused('Journal revision conflict or session scope mismatch')
    database.exec('COMMIT')
    if (released && incrementalVacuum) database.exec('PRAGMA incremental_vacuum(4096)')
    return null
  } catch (error) {if (database.isTransaction) database.exec('ROLLBACK'); throw error}
}

function execute(id: number, request: Exclude<Request, {operation: 'commit'}>): Result {
  switch (request.operation) {
    case 'release': return release(request.scope, request.expected, request.owner)
    case 'openFile': return openFile(request.scope)
    case 'stageFile': return stageFile(request)
    case 'discardFile': return discardFile(request.handle)
    case 'filePage': return filePage(request.scope, request.root, request.range)
    case 'checkpoint': return read(checkpointPage(false, request.scope, options.valueBytes, request.limit, request.selection, request.after, request.at))
    case 'events': return read(events(false, request.scope, options.valueBytes, request.range))
    case 'sessions': {
      const {sql, values} = catalogQuery(request.runtime, request.filter, request.limit)
      return catalogPage(rows(sql, ...values), request.limit)
    }
    case 'owned': {
      const {runtime, after, limit, custody} = request
      return rows(`SELECT journal AS id, revision, generation FROM sessions
        WHERE runtime=? AND kind='session' AND custody=? AND journal>? ORDER BY journal LIMIT ?`,
      runtime, custody, after, limit).map(row => ({id: String(row.id), revision: Number(row.revision), generation: Number(row.generation)}))
    }
    case 'pending': {
      const {sql, values} = wakeQuery(request.runtime, request.at, request.after, request.limit)
      return wakePage(rows(sql, ...values), request.runtime, request.at, request.limit)
    }
    case 'content': return executeQueries(contentPage(false, request.scope, options.valueBytes, request.refs))
    case 'receipt': return read(journalReceipt(false, request.scope, request.request))
    case 'admissionReceipt': return read(journalReceipt(false, request.scope))
    case 'stateVersion': return read(stateVersion(false, request.scope, request.revision, request.namespace, request.key))
    case 'snapshot': return read(statePage(false, request.scope, options.valueBytes, request.selection))
    case 'volumeRuntime': return volumeRuntime(database, !options.readOnly, request.expected)
    case 'inventory': {
      if (options.readOnly !== 'immutable') throw new Error('Inspection requires released storage')
      // Only a completed check can extend the wait. Coalesce progress locally
      // so even very large volumes need only a few messages.
      const interval = options.timeoutMs / 2
      let next = performance.now() + interval
      return inspectInventory(database, request.runtime, options.valueBytes, () => {
        const now = performance.now()
        if (now < next) return
        port.postMessage([{id, progress: 'inventory'} satisfies Reply])
        next = now + interval
      })
    }
    case 'sessionIds':
      if (options.readOnly !== 'immutable') throw new Error('Inspection requires released storage')
      return rows("SELECT journal FROM sessions WHERE runtime=? AND kind='session' AND journal>? ORDER BY journal LIMIT ?",
        request.runtime, request.after, request.limit).map(row => String(row.journal))
    case 'close': {
      const handle = staged.keys().next().value
      if (handle !== undefined) discardFile(handle)
      if (staged.size) return true
      database.close()
      return false
    }
  }
}

function failure(id: number, error: unknown): Reply {
  return {id, error: error instanceof Error ? error.message : 'Storage operation failed',
    ...(error instanceof HistoryExpired && error.scope && {scope: error.scope}),
    refused: error instanceof HistoryExpired ? 'expired' : error instanceof CommitRefused}
}

const commits: {id: number; proposal: StorageCommit}[] = []
let scheduled: NodeJS.Immediate | undefined
function flush() {
  if (!commits.length) return
  clearImmediate(scheduled)
  scheduled = undefined
  const replies: Reply[] = []
  let began = false
  try {
    database.exec('BEGIN IMMEDIATE')
    began = true
    for (const {id, proposal} of commits) {
      database.exec('SAVEPOINT proposal')
      try {replies.push({id, result: commit(proposal)})}
      catch (error) {
        if (!database.isTransaction) throw error
        database.exec('ROLLBACK TO proposal')
        replies.push(failure(id, error instanceof CommitRefused ? error :
          new CommitRefused(error instanceof Error ? error.message : 'Storage commit refused')))
      }
      database.exec('RELEASE proposal')
    }
    database.exec('COMMIT')
  } catch (error) {
    let cause = error
    if (!began) cause = new CommitRefused('Storage writer is unavailable')
    else if (database.isTransaction) {
      database.exec('ROLLBACK')
      cause = new CommitRefused('Storage transaction rolled back', {cause: error})
    }
    port.postMessage(commits.map(({id}) => failure(id, cause)))
    commits.length = 0
    return
  }
  commits.length = 0
  port.postMessage(replies)
}

try {
  port.postMessage([{id: 0, phase: 'database'} satisfies Reply])
  const inspected = options.readOnly === 'immutable' ? requireCheckpointedFile(path) : null
  database = openDatabase(path, {timeout: Math.floor(options.timeoutMs / 2), readOnly: options.readOnly ?? false, allowExtension: false})
  database.exec('PRAGMA trusted_schema=OFF')
  if (!options.readOnly) {
    database.exec(durableSync)
    if (rows('PRAGMA synchronous')[0]?.synchronous !== 3 || process.platform === 'darwin' && rows('PRAGMA fullfsync')[0]?.fullfsync !== 1)
      throw new Error('Required storage durability is unavailable')
  }
  try {
    port.postMessage([{id: 0, phase: 'schema'} satisfies Reply])
    prepareSchema(database, !options.readOnly, !options.readOnly ? {backupPath: path} : undefined)
    if (!options.readOnly) incrementalVacuum = Number(rows('PRAGMA auto_vacuum')[0]?.auto_vacuum) === 2
  } catch (error) {database.close(); throw error}
  if (!options.readOnly) {
    const mode = rows('PRAGMA journal_mode = WAL')[0]?.journal_mode
    if (mode !== 'wal') throw new Error('Required storage durability is unavailable')
  }
  database.exec('PRAGMA foreign_keys = ON')
  port.postMessage([{id: 0, result: inspected} satisfies Reply])
  port.on('message', ({id, request}: {id: number; request: Request}) => {
    if (request.operation === 'commit') {
      commits.push({id, proposal: request.commit})
      scheduled ??= setImmediate(flush)
      return
    }
    flush()
    try {
      const result = execute(id, request)
      const reply = [{id, result} satisfies Reply]
      if (result instanceof Uint8Array) port.postMessage(reply, [result.buffer as ArrayBuffer])
      else port.postMessage(reply)
      if (request.operation === 'close' && result === false) port.close()
    } catch (error) {port.postMessage([failure(id, error)])}
  })
} catch (error) {
  port.postMessage([{id: 0, error: error instanceof Error ? error.message : 'Storage open failed', refused: true} satisfies Reply])
  port.close()
}
