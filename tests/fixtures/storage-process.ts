import { writeSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { FileStore } from '../../adapters/stores/file.ts'
import { History } from '../../machine/history/history.ts'

const [mode, path] = process.argv.slice(2)
if (!path) throw new Error('Missing storage path')
const history = new History(new FileStore(path), () => 'storage-process')
if (mode === 'open') history.close()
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
  history.commit(history.revision, [{ type: 'crash-test' }], ['owned payload'.repeat(100_000)])
  history.close()
}
