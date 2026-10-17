import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, readdir} from 'node:fs/promises'
import {statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {Worker} from 'node:worker_threads'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {SqliteShard} from '../adapters/stores/sqlite-shard.ts'
import {journalLayout} from '../adapters/stores/layout.ts'
import {repackJournals} from '../composition/journal-repack.ts'
import {History} from '../machine/history/history.ts'
import {State, stateUpdates} from '../machine/history/state.ts'
import {address, encode, EncodedValue} from '../machine/memory/value.ts'
import {createRecord} from '../machine/history/record.ts'
import {reference} from '../machine/memory/reference.ts'
import type {Commit} from '../machine/history/store.ts'

test('shared physical journal isolates History, excludes rivals and retains placement when worker count changes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-journal-'))
  let pool = new FileStorePool(2, root)
  const histories: History[] = []
  t.after(async () => {await Promise.allSettled(histories.map(h => h.close())); await pool.close(); await rm(root, {recursive: true, force: true})})
  for (let i = 0; i < 24; i++) {
    const history = await History.open(new FileStore(join(root, i + '.sqlite'), {}, pool), () => 'machine-' + i)
    histories.push(history)
    await history.commit(history.revision, [{type: 'accepted', i}], ['private-' + i])
  }
  assert.equal((await readdir(root)).filter(name => name.endsWith('.sqlite')).length, 0)
  assert.equal((await readdir(join(root, '.journals'))).filter(name => name.endsWith('.sqlite')).length, 2)
  const duplicate = new FileStore(join(root, '0.sqlite'), {}, pool)
  await assert.rejects(Array.fromAsync(duplicate.read()), /already owned/)
  await duplicate.close()
  const rival = new FileStorePool(3, root), outside = new FileStore(join(root, '0.sqlite'), {}, rival)
  await assert.rejects(Array.fromAsync(outside.read()), /locked|busy/i)
  await outside.close(); await rival.close()
  await assert.rejects(histories[0]!.value(address('private-1')), /Unknown/)
  await histories[0]!.close()
  await histories[1]!.commit(histories[1]!.revision, [{type: 'peer-continues'}])
  await Promise.all(histories.map(h => h.close())); await pool.close()
  pool = new FileStorePool(3, root)
  histories.length = 0
  for (let i = 0; i < 24; i++) {
    const history = await History.open(new FileStore(join(root, i + '.sqlite'), {}, pool), () => assert.fail('Must recover original History'))
    histories.push(history)
    assert.equal(history.machineId, 'machine-' + i)
    assert.equal(await history.value(address('private-' + i)), 'private-' + i)
    assert.equal(history.revision, i === 1 ? 3 : 2)
  }
  assert.equal((await readdir(join(root, '.journals'))).filter(name => name.endsWith('.sqlite')).length, 2)
})

test('read-only shared inspection retains its namespace and checkpoints while peers keep writing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-inspection-')), pool = new FileStorePool(1, root)
  const path = join(root, 'original.sqlite'), original = new FileStore(path, {}, pool)
  const history = await History.open(original, () => 'original'), peer = await History.open(new FileStore(join(root, 'peer.sqlite'), {}, pool), () => 'peer')
  const inspection = new FileStore(path, {readOnly: true}, pool)
  t.after(async () => {await history.close(); await inspection.close(); await peer.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  await assert.rejects(Array.fromAsync(inspection.read()), /already owned/)
  await inspection.close()
  const checkpoint = await original.checkpoint('inspection-witness', {retained: true})
  const before = await Array.fromAsync(original.read())
  await history.close()
  const reader = new FileStore(path, {readOnly: true}, pool)
  try {
    assert.deepEqual(await Array.fromAsync(reader.read()), before)
    await assert.rejects(reader.append(history.revision, '{}'), /read-only/)
    await assert.rejects(reader.reset(history.revision, '{}'), /read-only/)
    await assert.rejects(reader.initialize([{sequence: 0, record: '{}'}]), /read-only/)
    await assert.rejects(reader.checkpoint('inspection-witness', {retained: false}), /read-only/)
    assert.deepEqual(await reader.checkpoint('inspection-witness'), checkpoint)
    await peer.commit(peer.revision, [{type: 'independent-progress'}], ['neighbor'])
    assert.equal(await peer.value(address('neighbor')), 'neighbor')
    assert.deepEqual(await Array.fromAsync(reader.read()), before)
    const rival = new FileStore(path, {}, pool)
    try {await assert.rejects(Array.fromAsync(rival.read()), /already owned/)} finally {await rival.close()}
  } finally {await reader.close()}
  const replacement = await History.open(new FileStore(path, {}, pool), () => assert.fail('Original history must remain'))
  try {assert.equal(replacement.machineId, 'original'); assert.equal(replacement.revision, history.revision)} finally {await replacement.close()}
})

test('shared Reset publishes one complete namespace generation and rolls back a rejected replacement without touching peers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-reset-')), path = join(root, 'shared.sqlite')
  const shard = new SqliteShard(path), a = shard.open('a'), b = shard.open('b')
  t.after(async () => {a.close(); b.close(); shard.close(); await rm(root, {recursive: true, force: true})})
  const commit = (machineId: string, sequence = 0): Commit => ({version: 1, machineId, sequence, previous: null, values: [], events: []})
  const first = encode(createRecord(commit('a'), {}, () => false)), peer = encode(createRecord(commit('b'), {}, () => false))
  a.initialize([{sequence: 0, record: first}]); b.initialize([{sequence: 0, record: peer}])
  const reset = encode(createRecord(commit('a', 1), {}, () => false))
  assert.throws(() => a.reset(1, reset, [{sequence: 3, record: first}]), /replacement sequence/)
  assert.deepEqual(a.page(-1), [{sequence: 0, record: first}])
  assert.deepEqual(b.page(-1), [{sequence: 0, record: peer}])
  a.reset(1, reset)
  assert.deepEqual(a.page(-1), [{sequence: 1, record: reset}])
  assert.deepEqual(b.page(-1), [{sequence: 0, record: peer}])
  assert.throws(() => a.reset(1, reset), /Stale/)
  a.close(); b.close(); shard.close()
  const db = new DatabaseSync(path, {readOnly: true})
  try {assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')}
  finally {db.close()}
})

test('shared content lookup is scoped even when peer records reuse identical physical content hashes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-content-')), shard = new SqliteShard(join(root, 'shared.sqlite'))
  const a = shard.open('a'), b = shard.open('b'), missing = shard.open('missing')
  t.after(async () => {a.close(); b.close(); missing.close(); shard.close(); await rm(root, {recursive: true, force: true})})
  const value = new EncodedValue({text: 'shared structure'.repeat(1000)})
  const record = (machineId: string) => createRecord({version: 1, machineId, sequence: 0, previous: null, values: [], events: []}, {[value.ref]: value}, () => false)
  const first = record('a'), second = record('b')
  a.initialize([{sequence: 0, record: encode(first)}]); b.initialize([{sequence: 0, record: encode(second)}])
  const ref = Object.keys(first.blocks)[0]!
  assert.deepEqual(a.get([{sequence: 0, ref}]), [encode(first.blocks[ref]!)])
  assert.deepEqual(b.get([{sequence: 0, ref}]), a.get([{sequence: 0, ref}]))
  assert.deepEqual(missing.get([{sequence: 0, ref}]), [undefined])
  // A page returns each record exactly as written, its pages included.
  assert.equal(a.page(-1)[0]!.record, encode(first))
  assert.ok(Object.keys(first.blocks).length > 1)
  // Several records on one page each receive exactly their own content pages.
  const several = shard.open('several')
  const records = Array.from({length: 3}, (_, sequence) => {
    const content = new EncodedValue({text: ('record ' + sequence + ' ').repeat(3000)})
    return createRecord({version: 1, machineId: 'several', sequence, previous: null, values: [], events: []}, {[content.ref]: content}, () => false)
  })
  several.initialize(records.map((record, sequence) => ({sequence, record: encode(record)})))
  assert.deepEqual(several.page(-1).map(item => item.record), records.map(record => encode(record)))
  assert.ok(records.every(record => Object.keys(record.blocks).length > 1))
  several.close()
})

test('shared activation refuses an existing private History instead of creating an empty replacement', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-migration-')), path = join(root, 'machine.sqlite')
  const original = await History.open(new FileStore(path), () => 'retained-machine')
  await original.commit(original.revision, [{type: 'retained'}], ['keep me']); await original.close()
  const pool = new FileStorePool(1, root), shared = new FileStore(path, {}, pool)
  t.after(async () => {await shared.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  await assert.rejects(Array.fromAsync(shared.read()), /explicit migration/)
  const restored = await History.open(new FileStore(path), () => assert.fail())
  try {assert.equal(restored.machineId, 'retained-machine'); assert.equal(await restored.value(address('keep me')), 'keep me')}
  finally {await restored.close()}
})

test('waiting shared writes group physical commits while a stale neighbor retains only its original record', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-batch-')), pool = new FileStorePool(1, root)
  const stores = Array.from({length: 16}, (_, i) => new FileStore(join(root, i + '.sqlite'), {}, pool))
  t.after(async () => {await Promise.all(stores.map(store => store.close())); await pool.close(); await rm(root, {recursive: true, force: true})})
  const origin = (i: number): Commit => ({version: 1, machineId: 'machine-' + i, sequence: 0, previous: null, values: [], events: []})
  await Promise.all(stores.map((store, i) => store.initialize([{sequence: 0, record: encode(createRecord(origin(i), {}, () => false))}])))
  const batches: number[] = [], post = Worker.prototype.postMessage
  t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (args[0]?.operation === 'batch') batches.push(args[0].requests.length)
    post.apply(this, args)
  })
  const replies = await Promise.allSettled(stores.map((store, i) => store.append(i === 3 ? 17 : 1,
    encode(createRecord({...origin(i), sequence: 1, previous: reference(address(origin(i))), events: [{type: 'committed'}]}, {}, () => false)))))
  assert.ok(batches.some(size => size > 1), 'The actual worker protocol must deliver shared write groups')
  for (const [i, store] of stores.entries()) {
    assert.equal(replies[i]!.status, i === 3 ? 'rejected' : 'fulfilled')
    assert.equal((await Array.fromAsync(store.read())).length, i === 3 ? 1 : 2)
  }
})

test('a shared write group syncs once and an inner failure rolls back only that operation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-commit-')), shard = new SqliteShard(join(root, 'shared.sqlite'))
  const a = shard.open('a'), b = shard.open('b')
  t.after(async () => {a.close(); b.close(); shard.close(); await rm(root, {recursive: true, force: true})})
  const record = (machineId: string, sequence: number) => encode(createRecord({version: 1, machineId, sequence, previous: null, values: [], events: []}, {}, () => false))
  a.initialize([{sequence: 0, record: record('a', 0)}]); b.initialize([{sequence: 0, record: record('b', 0)}])
  let commits = 0
  const original = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    if (sql === 'COMMIT') commits++
    return original.call(this, sql)
  })
  shard.batch(() => {
    a.append(1, record('a', 1))
    assert.throws(() => b.append(19, record('b', 19)), /Stale/)
    b.append(1, record('b', 1))
  })
  assert.equal(commits, 1)
  assert.equal(a.page(-1).length, 2); assert.equal(b.page(-1).length, 2)
})

test('failed physical group commit publishes neither namespace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-rollback-')), shard = new SqliteShard(join(root, 'shared.sqlite'))
  const a = shard.open('a'), b = shard.open('b')
  t.after(async () => {a.close(); b.close(); shard.close(); await rm(root, {recursive: true, force: true})})
  const record = (machineId: string, sequence: number) => encode(createRecord({version: 1, machineId, sequence, previous: null, values: [], events: []}, {}, () => false))
  a.initialize([{sequence: 0, record: record('a', 0)}]); b.initialize([{sequence: 0, record: record('b', 0)}])
  const original = DatabaseSync.prototype.exec
  const mock = t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    if (sql === 'COMMIT') throw new Error('injected sync refusal')
    return original.call(this, sql)
  })
  assert.throws(() => shard.batch(() => {a.append(1, record('a', 1)); b.append(1, record('b', 1))}), /sync refusal/)
  mock.mock.restore()
  assert.deepEqual(a.page(-1), [{sequence: 0, record: record('a', 0)}])
  assert.deepEqual(b.page(-1), [{sequence: 0, record: record('b', 0)}])
})

test('History Reset retains configured State in its shared namespace while the neighboring machine keeps running', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-history-reset-')), pool = new FileStorePool(1, root)
  const path = join(root, 'a.sqlite'), history = await History.open(new FileStore(path, {}, pool), () => 'a')
  const peer = await History.open(new FileStore(join(root, 'b.sqlite'), {}, pool), () => 'b')
  let restored: History | undefined
  t.after(async () => {await history.close(); await peer.close(); await restored?.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  const setup = [{namespace: 'configuration', key: 'keep', version: 0, value: {secret: 'original configured state'}}]
  await new State(history).setBatch(setup)
  await history.commit(history.revision, [{type: 'discard-me'}], ['old private content'])
  const replacement = await history.replacement(stateUpdates(setup), setup.map(item => item.value), [])
  const expected = {machineId: history.machineId, generation: history.generation, revision: history.revision}
  await history.close()
  await History.erase(new FileStore(path, {erasing: true}, pool), expected, () => {}, replacement)
  await peer.commit(peer.revision, [{type: 'neighbor-still-running'}], ['neighbor content'])
  restored = await History.open(new FileStore(path, {}, pool), () => assert.fail())
  assert.equal(restored.machineId, expected.machineId)
  assert.equal(restored.generation, expected.revision)
  assert.deepEqual((await new State(restored).get('configuration', 'keep')).value, setup[0]!.value)
  assert.equal(restored.has(address('old private content')), false)
  assert.equal(await peer.value(address('neighbor content')), 'neighbor content')
})

test('a damaged value in a shared journal refuses only its own reads, while the journal opens and its neighbor reads on', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-damage-'))
  let pool = new FileStorePool(1, root)
  const histories: History[] = []
  t.after(async () => {await Promise.allSettled(histories.map(h => h.close())); await pool.close(); await rm(root, {recursive: true, force: true})})
  const values = ['damaged-'.repeat(2000), 'neighbor-'.repeat(2000)]
  for (const [i, value] of values.entries()) {
    const history = await History.open(new FileStore(join(root, i + '.sqlite'), {}, pool), () => 'machine-' + i)
    await history.commit(history.revision, [{type: 'accepted', i}], [value])
    await history.close()
  }
  await pool.close()
  const journal = (await readdir(join(root, '.journals'))).find(name => name.endsWith('.sqlite'))!
  const db = new DatabaseSync(join(root, '.journals', journal))
  assert.ok(Number(db.prepare(`UPDATE blocks SET body = replace(body, 'damaged-', 'altered-') WHERE body LIKE '%damaged-%'`).run().changes) >= 1)
  db.close()
  pool = new FileStorePool(1, root)
  // Opening reads envelopes and page links; a page is verified when it is read.
  const damaged = await History.open(new FileStore(join(root, '0.sqlite'), {}, pool), () => assert.fail('Must recover original History'))
  histories.push(damaged)
  await assert.rejects(damaged.value(address(values[0])), /Invalid immutable content block/)
  const neighbor = await History.open(new FileStore(join(root, '1.sqlite'), {}, pool), () => assert.fail('Must recover original History'))
  histories.push(neighbor)
  assert.equal(await neighbor.value(address(values[1])), values[1])
})

test('a layout 2 shared journal converts offline and every machine reopens its History from it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-repack-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const layout = journalLayout(root, 1), values = new Map<string, string>()
  const path = layout(join(root, 'a.sqlite')).path, db = new DatabaseSync(path)
  db.exec(`CREATE TABLE commits (namespace TEXT NOT NULL, sequence INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY(namespace, sequence)) STRICT, WITHOUT ROWID;
    CREATE TABLE blocks (namespace TEXT NOT NULL, ref TEXT NOT NULL, sequence INTEGER NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(namespace, ref), FOREIGN KEY(namespace, sequence) REFERENCES commits(namespace, sequence)) STRICT, WITHOUT ROWID;
    CREATE INDEX blocks_sequence ON blocks(namespace, sequence);
    CREATE TABLE checkpoints (namespace TEXT NOT NULL, key TEXT NOT NULL, head TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(namespace, key)) STRICT, WITHOUT ROWID;
    PRAGMA application_id=${0x42455253}; PRAGMA user_version=2`)
  for (const machine of ['a', 'b']) {
    const namespace = layout(join(root, machine + '.sqlite')).namespace, text = `${machine} retained source\n`.repeat(3000), ref = address(text)
    const origin: Commit = {version: 1, machineId: 'layout-two-' + machine, sequence: 0, previous: null, values: [], events: []}
    const next: Commit = {...origin, sequence: 1, previous: reference(address(origin)), values: [reference(ref)], events: [{type: 'kept'}]}
    for (const record of [createRecord(origin, {}, () => false), createRecord(next, {[ref]: new EncodedValue(text)}, () => false)]) {
      const {blocks, ...envelope} = record
      db.prepare('INSERT INTO commits VALUES (?, ?, ?)').run(namespace, record.commit.sequence, encode({...envelope, checksum: address(record)}))
      for (const [page, body] of Object.entries(blocks)) db.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?)').run(namespace, page, record.commit.sequence, encode(body))
    }
    values.set(machine, text)
  }
  db.close()
  const report = repackJournals(root)
  assert.deepEqual(report.map(item => [item.namespaces, item.commits]), [[2, 4]])
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600, 'A converted shard is readable only by its owner')
  const reopened = new FileStorePool(1, root)
  try {
    for (const [machine, text] of values) {
      const history = await History.open(new FileStore(join(root, machine + '.sqlite'), {}, reopened), () => assert.fail('Must keep the original machine'))
      try {
        assert.equal(history.machineId, 'layout-two-' + machine)
        assert.equal(await history.value(address(text)), text)
      } finally {await history.close()}
    }
  } finally {await reopened.close()}
})
