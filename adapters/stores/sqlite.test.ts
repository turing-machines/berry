import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {SqliteStore} from './sqlite.ts'
import {createRecord} from '../../machine/history/record.ts'
import {address, encode, EncodedValue} from '../../machine/memory/value.ts'
import type {Commit} from '../../machine/history/store.ts'
import {reference} from '../../machine/memory/reference.ts'

test('macOS enables full device-cache sync before writing each History generation', {skip: process.platform !== 'darwin'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-fullfsync-')), path = join(directory, 'history.sqlite')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const original = DatabaseSync.prototype.exec, flags: unknown[] = []
  t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    original.call(this, sql)
    if (sql.includes('PRAGMA synchronous=EXTRA')) flags.push(this.prepare('PRAGMA fullfsync').get()!.fullfsync)
  })
  const store = new SqliteStore(path)
  try {
    const commit: Commit = {version: 1, machineId: 'fullfsync', sequence: 0, previous: null, values: [], events: []}
    store.initialize([{sequence: 0, record: encode(createRecord(commit, {}, () => false))}])
    store.reset(1, encode(createRecord({...commit, sequence: 1}, {}, () => false)))
    assert.deepEqual(flags, [1, 1, 1], 'Initial writer, staged Reset generation and reopened writer must all request F_FULLFSYNC')
  } finally {store.close()}
})

test('SQLite keeps one indexed payload copy and rolls back metadata with a rejected record', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-indexed-pages-')), path = join(directory, 'history.sqlite')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const store = new SqliteStore(path)
  t.after(() => store.close())
  const data = {text: 'original source\n'.repeat(8192)}, ref = address(data)
  const first: Commit = {version: 1, machineId: 'indexed-pages', sequence: 0, previous: null, values: [reference(ref)], events: []}
  const record = createRecord(first, {[ref]: new EncodedValue(data)}, () => false)
  const repeated = createRecord({...first, sequence: 1, previous: reference(address(first))}, {[ref]: new EncodedValue(data)}, () => false)
  assert.throws(() => store.initialize([{sequence: 0, record: encode(record)}, {sequence: 1, record: encode({...repeated, commit: {...repeated.commit, sequence: 2}})}]), /Invalid journal sequence/)
  assert.deepEqual(store.page(-1), [], 'A page insertion failure must roll back earlier metadata and pages')
  store.initialize([{sequence: 0, record: encode(record)}])
  for (const [ref, block] of Object.entries(record.blocks)) assert.deepEqual(store.get([{sequence: 0, ref}]), [encode(block)])
  assert.deepEqual(store.page(-1), [{sequence: 0, record: encode(record)}])
  store.close()
  const database = new DatabaseSync(path, {readOnly: true})
  try {
    const metadata = String(database.prepare('SELECT envelope FROM commits').get()!.envelope)
    assert.equal(Object.hasOwn(JSON.parse(metadata), 'blocks'), false)
    assert.equal(metadata.includes('original source'), false, 'Commit metadata must not hold another payload copy')
    assert.equal(database.prepare('SELECT count(*) AS n FROM blocks').get()!.n, Object.keys(record.blocks).length)
    const plan = database.prepare('EXPLAIN QUERY PLAN SELECT body FROM blocks WHERE ref = ? AND sequence = ?').all(Buffer.from(ref.slice(7), 'hex'), 0)
    assert.ok(plan.some(row => /SEARCH blocks USING INDEX/.test(String(row.detail))), 'Selected reads require an indexed lookup')
  } finally {database.close()}
})

test('a layout 2 History upgrades once in place and keeps every commit and page', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-journal-upgrade-')), path = join(directory, 'history.sqlite')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const data = {text: 'retained source\n'.repeat(4096)}, ref = address(data)
  const first: Commit = {version: 1, machineId: 'upgrade', sequence: 0, previous: null, values: [], events: []}
  const second: Commit = {version: 1, machineId: 'upgrade', sequence: 1, previous: reference(address(first)), values: [reference(ref)], events: [{type: 'kept'}]}
  const records = [createRecord(first, {}, () => false), createRecord(second, {[ref]: new EncodedValue(data)}, () => false)]
  const legacy = new DatabaseSync(path)
  legacy.exec(`CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT;
    CREATE TABLE blocks (ref TEXT PRIMARY KEY, sequence INTEGER NOT NULL REFERENCES commits(sequence), value TEXT NOT NULL) STRICT;
    CREATE INDEX blocks_sequence ON blocks(sequence); PRAGMA application_id=${0x42455259}; PRAGMA user_version=2`)
  for (const {blocks, ...envelope} of records) {
    legacy.prepare('INSERT INTO commits VALUES (?, ?)').run(envelope.commit.sequence, encode({...envelope, checksum: address('layout 2')}))
    for (const [page, body] of Object.entries(blocks)) legacy.prepare('INSERT INTO blocks VALUES (?, ?, ?)').run(page, envelope.commit.sequence, encode(body))
  }
  legacy.close()
  const store = new SqliteStore(path)
  try {
    assert.deepEqual(store.page(-1), records.map(record => ({sequence: record.commit.sequence, record: encode(record)})))
    for (const [page, body] of Object.entries(records[1]!.blocks)) assert.deepEqual(store.get([{sequence: 1, ref: page}]), [encode(body)])
  } finally {store.close()}
  const upgraded = new DatabaseSync(path, {readOnly: true})
  try {assert.equal(upgraded.prepare('PRAGMA user_version').get()!.user_version, 3)} finally {upgraded.close()}
})
