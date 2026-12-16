import {createHash} from 'node:crypto'
import {filePageBytes} from '../../runtime/memory/file.ts'
import type {DatabaseSync} from 'node:sqlite'
import {createReadStream, lstatSync} from 'node:fs'
import {copyFile, mkdtempDisposable, rename} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {checkVolumeScope} from './sqlite-runtime.ts'
import {openDatabase} from './sqlite-database.ts'
import {schemaState, prepareSchema} from './sqlite-schema.ts'
import {blobCodec, bytesToDigest, decodeJsonBlob} from './blob-codec.ts'
import {storedContent} from './acceptance.ts'
import {FileIntegrity} from './file-integrity.ts'
import {inventoryQueries, lineage, retainedBlob} from './journal-query.ts'

export type Inventory = Readonly<{journals: number; records: number}>

function volumeFiles(path: string) {
  const files = new Map<string, string>()
  for (const suffix of ['', '-wal', '-journal']) {
    const file = lstatSync(path + suffix, {bigint: true, throwIfNoEntry: false})
    if (!file && suffix) continue
    if (!file?.isFile()) throw new Error('Inspection requires a regular database file')
    if (!suffix || file.size) files.set(suffix, [file.dev, file.ino, file.size, file.ctimeNs].join('/'))
  }
  return files
}

export function requireCheckpointedFile(path: string): string {
  const files = volumeFiles(path)
  if (files.size > 1) throw new Error('Release and recover the journal before inspection')
  return files.get('')!
}

export async function inspectStoppedFile<T>(path: string, signal: AbortSignal, inspect: (path: string) => Promise<T>) {
  signal.throwIfAborted()
  const files = volumeFiles(path)
  const unchanged = () => {
    const current = volumeFiles(path)
    if (files.size !== current.size || [...files].some(([name, id]) => current.get(name) !== id)) throw new Error('Storage changed during inspection')
  }
  const read = async (prepared: string) => {
    const result = await inspect(prepared)
    unchanged()
    return result
  }
  if (files.size === 1) {
    using original = openDatabase(path, {readOnly: 'immutable'})
    if (schemaState(original) === 'current') return read(path)
  }
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-inspect-'))
  const copy = join(directory.path, 'volume'), snapshot = join(directory.path, 'snapshot')
  for (const suffix of files.keys()) {
    signal.throwIfAborted()
    await copyFile(path + suffix, copy + suffix)
  }
  unchanged()
  {
    using db = openDatabase(copy)
    if (db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode !== 'delete') throw new Error('Could not checkpoint the inspection copy')
    prepareSchema(db, true)
  }
  await rename(copy, snapshot)
  return await read(snapshot)
}

export async function sqliteSnapshot(path: string, original: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, {signal})) hash.update(chunk)
  if (requireCheckpointedFile(path) !== original) throw new Error('Storage changed during inspection')
  signal.throwIfAborted()
  return 'sha256:' + hash.digest('hex')
}

export function inspectInventory(db: DatabaseSync, runtime: string, valueBytes: number, progress?: () => void): Inventory {
  if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') throw new Error('Storage integrity check failed')
  progress?.()
  if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Storage integrity check failed')
  checkVolumeScope(db, runtime)
  const queries = inventoryQueries(false)
  for (const [sql, reason] of queries.checks) {
    if (db.prepare(sql).get(runtime)) throw new Error(reason)
    progress?.()
  }
  if (db.prepare('SELECT 1 FROM staged_chunks LIMIT 1').get()) throw new Error('Unfinished file upload remains in released storage')

  for (const row of db.prepare('SELECT sha256, codec, raw_bytes, data FROM blobs').iterate()) {
    const digest = bytesToDigest(row.sha256 as Uint8Array)
    const codec = Number(row.codec)
    const data = row.data as Uint8Array
    if (codec === blobCodec.binary) {
      if (FileIntegrity.pageDigest(data) !== digest) throw new Error('Corrupt stored file chunk')
    } else {
      const json = decodeJsonBlob(codec, data, Number(row.raw_bytes), valueBytes)
      storedContent(digest, json, valueBytes)
    }
    progress?.()
  }
  const assets = new Map<string, {bytes: number; hash: ReturnType<typeof createHash>; pages: number; seen: number}>()
  for (const row of db.prepare('SELECT digest, bytes FROM file_assets').iterate()) {
    const digest = bytesToDigest(row.digest as Uint8Array)
    const bytes = Number(row.bytes)
    assets.set(digest, {bytes, hash: createHash('sha256'), pages: Math.ceil(bytes / filePageBytes), seen: 0})
    progress?.()
  }
  for (const row of db.prepare('SELECT p.digest, p.ordinal, b.data FROM file_pages p JOIN blobs b ON b.id=p.chunk_id ORDER BY p.digest, p.ordinal').iterate()) {
    const asset = assets.get(bytesToDigest(row.digest as Uint8Array))
    const data = row.data as Uint8Array
    if (!asset || Number(row.ordinal) !== asset.seen || data.byteLength !== Math.min(filePageBytes, asset.bytes - asset.seen * filePageBytes))
      throw new Error('Corrupt retained file pages')
    asset.hash.update(data)
    asset.seen++
    progress?.()
  }
  for (const [digest, asset] of assets) {
    if (asset.seen !== asset.pages || 'sha256:' + asset.hash.digest('hex') !== digest) throw new Error('Corrupt retained file')
    progress?.()
  }
  const hasBlob = db.prepare(`${lineage('sid=?')} SELECT b.id, EXISTS(SELECT 1 FROM file_roots f WHERE f.blob_id=b.id) AS is_file
    FROM blobs b WHERE b.sha256=? AND EXISTS (${retainedBlob})`)
  for (const row of db.prepare(`SELECT e.sid, e.payload, b.codec, b.raw_bytes, b.data FROM entities e
    LEFT JOIN blobs b ON b.id=e.blob_id WHERE e.entity='call'`).iterate()) {
    const json = typeof row.payload === 'string' ? row.payload : decodeJsonBlob(Number(row.codec), row.data as Uint8Array, Number(row.raw_bytes), valueBytes)
    const call = JSON.parse(json) as {operands?: Record<string, unknown>}
    for (const [ref, kind] of Object.entries(call.operands ?? {})) {
      if (!ref.startsWith('sha256:') || ref.length !== 71) throw new Error('Missing retained Call operand')
      const grant = hasBlob.get(row.sid!, Buffer.from(ref.slice(7), 'hex'))
      if (!grant || (kind === 'file' && Number(grant.is_file) !== 1)) throw new Error('Missing retained Call operand')
    }
    progress?.()
  }
  const counts = db.prepare(queries.counts).get(runtime)!
  return {journals: Number(counts.journals), records: Number(counts.records)}
}
