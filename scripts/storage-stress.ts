import assert from 'node:assert/strict'
import {mkdtemp, rm, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {History} from '../runtime/history/history.ts'
import {State} from '../runtime/history/state.ts'
import {guardWorkload} from './workload.ts'

await guardWorkload()
if (process.argv.length !== 2) throw new Error('Usage: npm run test:storage:stress')
const writers = 8, writes = 256
const options = {entries: 64, valueBytes: 4096, pending: 64, timeoutMs: 5000}
const directory = await mkdtemp(join(tmpdir(), 'berry-storage-stress-'))
const database = join(directory, 'runtime.sqlite'), runtime = 'storage-stress'
let store: SQLiteStore | undefined
try {
  store = await SQLiteStore.open(database, options)
  const history = new History(runtime, store, store.limits)
  const started = performance.now()
  // Each producer owns an independent State namespace. All accepted receipts share
  // the runtime metadata journal, including a retry after losing its response.
  const outcomes = await Promise.allSettled(Array.from({length: writers}, async (_, index) => {
    const state = new State(history, 'writer/' + index)
    for (let revision = 0; revision < writes; revision++) {
      const write = {request: String(revision), expected: revision, changes: [{key: 'count', version: revision, value: revision + 1}]}
      const receipt = await state.write(write)
      if (revision === writes - 1) assert.deepEqual(await state.write(write), receipt)
    }
  }))
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason
  const commitMs = performance.now() - started
  await store.close()
  store = await SQLiteStore.open(database, {...options, readOnly: 'immutable'})
  const retained = new History(runtime, store, store.limits)
  const inventory = await store.inventory(runtime)
  assert.equal(inventory.records, writers * writes)
  for (let index = 0; index < writers; index++) {
    const state = new State(retained, 'writer/' + index)
    assert.deepEqual((await state.read(['count'])).entries, [{key: 'count', value: writes, version: writes}])
    assert.ok(await state.receipt(String(writes - 1)))
  }
  console.log(JSON.stringify({writers, commits: inventory.records, commitMs, databaseBytes: (await stat(database)).size}))
} finally {
  try {await store?.close()}
  finally {await rm(directory, {recursive: true, force: true})}
}
