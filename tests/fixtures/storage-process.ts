import { writeSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { SqliteStore } from '../../adapters/stores/sqlite.ts'
import { History } from '../../machine/history/history.ts'

const [mode, path] = process.argv.slice(2)
if (!path) throw new Error('Missing storage path')
// Exercise the exact worker-owned SQLite implementation in a disposable process
// so interruption can occur inside a transaction, before it acknowledges.
const sqlite = new SqliteStore(path)
const history = await History.open({
  async get(sequence, ref) { return sqlite.get(sequence, ref) },
  async *read() {
    let after = -1
    for (;;) {
      const records = sqlite.page(after)
      if (!records.length) return
      yield* records
      after = (JSON.parse(records.at(-1)!) as { commit: { sequence: number } }).commit.sequence
    }
  },
  async initialize(records) { sqlite.initialize(records) },
  async append(sequence, record) { sqlite.append(sequence, record) },
  async reset(sequence, record) { sqlite.reset(sequence, record) },
  async close() { sqlite.close() },
}, () => 'storage-process')
if (mode === 'open') await history.close()
else {
  const original = DatabaseSync.prototype.exec
  DatabaseSync.prototype.exec = function(sql: string): void {
    const pause = () => {
      writeSync(1, 'checkpoint\n')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000)
      throw new Error('Crash test controller did not terminate the worker')
    }
    if ((mode === 'before' && sql === 'BEGIN EXCLUSIVE') || (mode === 'during' && sql === 'COMMIT')) pause()
    original.call(this, sql)
    // Force dirty-page spill so the interrupted transaction has reached disk,
    // rather than exercising only SQLite's in-memory page cache.
    if (sql === 'BEGIN EXCLUSIVE') original.call(this, 'PRAGMA cache_size=-64')
    if (mode === 'after' && sql === 'COMMIT') pause()
  }
  await history.commit(history.revision, [{ type: 'crash-test' }], ['owned payload'.repeat(100_000)])
  await history.close()
}
