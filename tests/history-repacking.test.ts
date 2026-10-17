import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {repackHistory} from '../scripts/repack-history.ts'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {address, encode, EncodedValue, type Json} from '../machine/memory/value.ts'
import {createRecord} from '../machine/history/record.ts'
import {reference} from '../machine/memory/reference.ts'
import type {Commit} from '../machine/history/store.ts'

function original(path: string, corrupt = false) {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT; PRAGMA application_id=1111839321; PRAGMA user_version=1')
  const insert = db.prepare('INSERT INTO commits VALUES (?, ?)')
  const values = new Map<string, Json>()
  let previous: string | null = null
  const body = Array.from({length: 1024}, (_, n) => createHash('sha256').update(String(n)).digest('hex')).join('')
  for (let sequence = 17; sequence < 42; sequence++) {
    const value = {source: body.slice(0, 30000) + String(sequence) + body.slice(30000), metadata: {original: true}}
    const ref = address(value), entries = sequence === 17 ? {} : {[ref]: value}
    const commit: Commit = {version: 1, machineId: 'exact-original-machine', sequence,
      previous: previous === null ? null : reference(previous),
      events: sequence === 17 ? [] : [{type: 'fixture.observed', value: reference(ref)}],
      values: Object.keys(entries).map(reference)}
    previous = address(commit)
    insert.run(sequence, encode({commit, hash: previous, values: corrupt && sequence === 40 ? {[ref]: null} : entries}))
    values.set(previous, commit)
    if (sequence !== 17) values.set(ref, value)
  }
  db.close()
  return {values, head: previous}
}

test('offline conversion preserves every original value, commit and generation without changing its source', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-history-repack-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const source = join(directory, 'original.sqlite'), output = join(directory, 'packed.sqlite')
  const before = original(source), bytes = await readFile(source)
  const report = await repackHistory(source, output)
  assert.equal(report.head, before.head); assert.equal(report.generation, 17); assert.equal(report.revision, 42)
  assert.equal(report.values, before.values.size)
  assert.deepEqual(await readFile(source), bytes)
  assert.ok(report.bytes < (await stat(source)).size / 2)
  const history = await History.open(new FileStore(output), () => assert.fail('Must retain original identity'))
  try {
    assert.equal(history.machineId, 'exact-original-machine')
    for (const [ref, value] of before.values) assert.deepEqual(await history.value(ref), value)
  } finally {await history.close()}
  await assert.rejects(repackHistory(source, output), /new output/)
  t.diagnostic(JSON.stringify(report))
})

test('corruption, active writer and pending replacement never publish or replace a converted History', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-history-refuse-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const source = join(directory, 'corrupt.sqlite'), output = join(directory, 'packed.sqlite')
  original(source, true)
  const before = await readFile(source)
  await assert.rejects(repackHistory(source, output), /Invalid original immutable value/)
  await assert.rejects(stat(output), {code: 'ENOENT'})
  assert.deepEqual(await readFile(source), before)
  const held = new DatabaseSync(source + '.lock')
  held.exec('BEGIN EXCLUSIVE')
  try {await assert.rejects(repackHistory(source, output), /locked/)} finally {held.close()}
  await writeFile(source + '.reset', 'original replacement intent')
  await assert.rejects(repackHistory(source, output), /pending History replacement/)
  await assert.rejects(stat(output), {code: 'ENOENT'})
  assert.deepEqual(await readFile(source), before)
})

test('a layout 2 History repacks into the current journal with every commit, page and value', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-history-layout2-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const source = join(directory, 'layout2.sqlite'), output = join(directory, 'packed.sqlite')
  const values = new Map<string, Json>(), db = new DatabaseSync(source)
  db.exec(`CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT;
    CREATE TABLE blocks (ref TEXT PRIMARY KEY, sequence INTEGER NOT NULL REFERENCES commits(sequence), value TEXT NOT NULL) STRICT;
    CREATE INDEX blocks_sequence ON blocks(sequence); PRAGMA application_id=1111839321; PRAGMA user_version=2`)
  let previous: string | null = null
  const written = new Set<string>()
  for (let sequence = 3; sequence < 9; sequence++) {
    const value = {text: 'layout two source\n'.repeat(900 + sequence)}, ref = address(value), entries = sequence === 3 ? {} : {[ref]: new EncodedValue(value)}
    const commit: Commit = {version: 1, machineId: 'layout-two', sequence, previous: previous === null ? null : reference(previous),
      events: sequence === 3 ? [] : [{type: 'kept', value: reference(ref)}], values: Object.keys(entries).map(reference)}
    const {blocks, ...envelope} = createRecord(commit, entries, page => written.has(page))
    db.prepare('INSERT INTO commits VALUES (?, ?)').run(sequence, encode({...envelope, checksum: address({...envelope, blocks})}))
    for (const [page, body] of Object.entries(blocks)) {db.prepare('INSERT INTO blocks VALUES (?, ?, ?)').run(page, sequence, encode(body)); written.add(page)}
    previous = envelope.hash
    if (sequence !== 3) values.set(ref, value)
  }
  db.close()
  const report = await repackHistory(source, output)
  assert.equal(report.head, previous); assert.equal(report.generation, 3); assert.equal(report.revision, 9)
  const history = await History.open(new FileStore(output), () => assert.fail('Must retain original identity'))
  try {
    assert.equal(history.machineId, 'layout-two')
    for (const [ref, value] of values) assert.deepEqual(await history.value(ref), value)
  } finally {await history.close()}
})
