import {lineage, retainedBlob} from './journal-query.ts'
import {randomUUID} from 'node:crypto'
import type {PoolClient} from 'pg'
import {CommitRefused, type FileStorage, type Scope} from '../../runtime/history/store.ts'
import type {StorageCommit} from './commit.ts'
import type {FilePageRange, PageSink} from '../../runtime/memory/file.ts'
import type {PostgresDatabase} from './postgres-database.ts'
import {FileIntegrity} from './file-integrity.ts'
import {FileUpload} from './file-upload.ts'
import {digestToBytes} from './blob-codec.ts'

export class PostgresFiles implements FileStorage {
  readonly #database: PostgresDatabase
  readonly #limit: number
  readonly #uploads = new Map<string, {file: FileUpload; writing: boolean}>()

  constructor(database: PostgresDatabase, limit: number) {this.#database = database; this.#limit = limit}

  async stage(scope: Scope): Promise<PageSink> {
    if (!this.#database.writable || this.#uploads.size >= this.#limit) throw new CommitRefused('File staging unavailable')
    const handle = randomUUID(), runtime = scope.runtime
    const upload = {file: new FileUpload(scope), writing: false}
    this.#uploads.set(handle, upload)
    return {handle, append: async (index, input) => {
      if (!this.#database.writable || upload.writing || !FileIntegrity.isPage(input)) throw new CommitRefused('Invalid file upload boundary')
      const bytes = Buffer.from(input), digest = digestToBytes(upload.file.append(index, bytes))
      upload.writing = true
      try {
        await this.#database.transaction(true, async db => {
          if (!index) await db.query('INSERT INTO uploads(handle,staged_by) VALUES ($1,$2)', [handle, runtime])
          await db.query('INSERT INTO file_pages VALUES ($1,$2,$3,$4)', [handle, index, digest, bytes])
        })
      } catch (error) {upload.file.discard(); throw error}
      finally {upload.writing = false}
    }, discard: async () => {
      if (this.#database.closing) return this.#database.closing
      if (upload.writing) throw new Error('File write in progress')
      upload.file.discard()
      if (!this.#uploads.has(handle)) return
      await this.#database.transaction(true, db => this.#release(db, [handle]))
      this.#uploads.delete(handle)
    }}
  }

  async #release(db: PoolClient, handles: string[]) {
    await db.query('SELECT handle FROM uploads WHERE handle=ANY($1) ORDER BY handle FOR UPDATE', [handles])
    await db.query('DELETE FROM uploads u WHERE handle=ANY($1) AND NOT EXISTS (SELECT FROM file_assets a WHERE a.handle=u.handle)', [handles])
  }

  get staged(): number {return this.#uploads.size}

  async discardAll(db: PoolClient): Promise<void> {
    await this.#release(db, [...this.#uploads.keys()])
    this.#uploads.clear()
  }

  async publish(db: PoolClient, commit: StorageCommit, blobIds: ReadonlyMap<string, number>): Promise<void> {
    for (const file of commit.files ?? []) {
      const content = commit.bodies.get(file.root)
      const upload = this.#uploads.get(file.handle)
      if (!upload || upload.writing) throw new CommitRefused('Verified file upload is unavailable')
      const manifest = upload.file.seal(commit, content)
      const digest = digestToBytes(manifest.sha256)
      if (!manifest.bytes) await db.query('INSERT INTO uploads(handle,staged_by) VALUES ($1,$2) ON CONFLICT DO NOTHING', [file.handle, commit.runtime])
      const held = await db.query('SELECT handle FROM uploads WHERE handle=$1 FOR UPDATE', [file.handle])
      if (!held.rowCount) throw new Error('File upload has been released')
      await db.query(`WITH adopted AS (INSERT INTO file_assets VALUES ($1,$2) ON CONFLICT(digest) DO NOTHING RETURNING handle)
        UPDATE uploads SET staged_by=NULL FROM adopted WHERE uploads.handle=adopted.handle`, [digest, file.handle])
      await db.query('INSERT INTO file_roots VALUES ($1,$2) ON CONFLICT DO NOTHING', [blobIds.get(file.root)!, digest])
    }
  }

  async page(scope: Scope, root: string, range: FilePageRange): Promise<Uint8Array> {
    return this.#database.transaction(false, async db => {
      const sha = digestToBytes(root)
      const [row] = (await db.query(`${lineage('(runtime,kind,journal)=($1,$2,$3)')}
        SELECT substr(p.data, $6, $7) AS data FROM blobs b
        JOIN file_roots f ON f.blob_id=b.id
        JOIN file_assets a ON a.digest=f.digest
        JOIN file_pages p ON p.handle=a.handle AND p.ordinal=$5
        WHERE b.sha256=$4 AND EXISTS (${retainedBlob}) AND octet_length(p.data)=$8 AND p.hash=sha256(p.data)`,
      [scope.runtime, scope.journal.kind, scope.journal.id, sha, range.index, range.offset + 1, range.length, range.size])).rows
      if (!(row?.data instanceof Uint8Array)) throw new Error('Retained file page is unavailable')
      return row.data
    })
  }
}
