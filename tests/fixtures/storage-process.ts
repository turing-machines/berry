import {existsSync, writeFileSync, writeSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {isMainThread, workerData} from 'node:worker_threads'
import {SQLiteStore} from '../../adapters/storage/sqlite.ts'
import {History} from '../../runtime/history/history.ts'
import {State} from '../../runtime/history/state.ts'

if (isMainThread) {
  const path = process.argv[2]!
  const store = await SQLiteStore.open(path, {entries: 8, valueBytes: 512 * 1024, pending: 4, timeoutMs: 5000})
  try {
    const state = new State(new History('runtime', store, store.limits), 'settings')
    await state.write({request: 'baseline', expected: 0, changes: [{key: 'value', version: 0, value: 'original'}]})
    writeFileSync(path + '.armed', '')
    const payload = Array.from({length: 256 * 1024}, (_, i) => String.fromCharCode(33 + (((i * 2654435761) ^ (i >>> 3)) >>> 0) % 90)).join('')
    await state.write({request: 'update', expected: 1, changes: [
      {key: 'value', version: 1, value: 'accepted'}, {key: 'payload', version: 0, value: payload},
    ]})
    throw new Error('The selected transaction boundary was never interrupted')
  } finally {await store.close()}
} else {
  const phase = process.env.BERRY_TEST_STORAGE_CRASH
  const exec = DatabaseSync.prototype.exec
  const interrupt = () => {
    writeSync(1, 'interrupt ' + phase + '\n')
    process.kill(process.pid, 'SIGKILL')
  }
  // This preload runs inside the actual storage worker. Arm it only after
  // the first acknowledged State write, so schema creation cannot satisfy it.
  DatabaseSync.prototype.exec = function(sql) {
    if (!existsSync(workerData.path + '.armed')) return exec.call(this, sql)
    if (sql === 'BEGIN IMMEDIATE') {
      if (phase === 'before') interrupt()
      exec.call(this, 'PRAGMA cache_size=-32')
    }
    if (sql === 'COMMIT' && phase === 'during') interrupt()
    exec.call(this, sql)
    if (sql === 'COMMIT' && phase === 'after') interrupt()
  }
}
