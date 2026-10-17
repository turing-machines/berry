import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {journalLayout} from '../adapters/stores/layout.ts'
import {History} from '../machine/history/history.ts'
import {address} from '../machine/memory/value.ts'

test('checkpoints require the current committed head and never authorize a history reader or writer', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-checkpoint-')), pool = new FileStorePool(1, root)
  const a = new FileStore(join(root, 'a.sqlite'), {}, pool), b = new FileStore(join(root, 'b.sqlite'), {}, pool)
  const first = await History.open(a, () => 'first'), second = await History.open(b, () => 'second')
  t.after(async () => {await Promise.allSettled([first.close(), second.close()]); await pool.close(); await rm(root, {recursive: true, force: true})})
  const original = await Array.fromAsync(a.read())
  const point = await a.checkpoint('host-resume', {wakeAt: 1234})
  assert.deepEqual(point, {head: address(first.commits.at(-1)), machineId: 'first', value: {wakeAt: 1234}})
  assert.deepEqual(await Array.fromAsync(a.read()), original, 'A hint must not append, erase or rewrite accepted History')
  assert.equal(await b.checkpoint('host-resume'), undefined)
  await first.commit(first.revision, [{type: 'changed'}])
  assert.equal(await a.checkpoint('host-resume'), undefined, 'A subsequent commit invalidates its predecessor hint')
  await a.checkpoint('host-resume', {wakeAt: 5678})
  await first.close()
  const inspect = new FileStore(join(root, 'a.sqlite'), {checkpointOnly: true}, pool)
  try {
    assert.deepEqual((await inspect.checkpoint('host-resume'))?.value, {wakeAt: 5678})
    await assert.rejects(Array.fromAsync(inspect.read()), /Checkpoint inspection/)
    await assert.rejects(inspect.checkpoint('host-resume', null), /Checkpoint inspection/)
    await assert.rejects(inspect.append(2, 'forbidden'), /Checkpoint inspection/)
  } finally {await inspect.close()}
  const writer = new FileStore(join(root, 'a.sqlite'), {}, pool)
  try {assert.equal(await writer.checkpoint('host-resume'), undefined, 'Opening a new writer invalidates sleep before any new effect')}
  finally {await writer.close()}
})

test('shared journal reopen preserves History and checkpoint corruption cannot become wake authority', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-checkpoint-upgrade-')), path = join(root, 'state.sqlite')
  const pools: FileStorePool[] = []
  t.after(async () => {for (const pool of pools) await pool.close(); await rm(root, {recursive: true, force: true})})
  const pool = new FileStorePool(1, root); pools.push(pool)
  const store = new FileStore(path, {}, pool), history = await History.open(store, () => 'preserved')
  await history.commit(1, [{type: 'original'}])
  const original = await Array.fromAsync(store.read())
  await history.close(); await pool.close()
  const dbPath = journalLayout(root, 1)(path).path
  const upgraded = new FileStorePool(1, root); pools.push(upgraded)
  const fresh = new FileStore(path, {}, upgraded)
  assert.deepEqual(await Array.fromAsync(fresh.read()), original)
  await fresh.checkpoint('host-resume', {wakeAt: 1})
  await assert.rejects(fresh.checkpoint('host-resume', {text: 'x'.repeat(16384)}), /16 KiB/)
  assert.deepEqual((await fresh.checkpoint('host-resume'))?.value, {wakeAt: 1}, 'An oversized write rolls back atomically')
  await fresh.close(); await upgraded.close()
  const db = new DatabaseSync(dbPath)
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 3)
  db.prepare('UPDATE checkpoints SET value = ?').run('{"broken":"hint"}'); db.close()
  const readerPool = new FileStorePool(1, root); pools.push(readerPool)
  const reader = new FileStore(path, {checkpointOnly: true}, readerPool)
  try {assert.equal(await reader.checkpoint('host-resume'), undefined)} finally {await reader.close()}
  const check = new FileStore(path, {}, readerPool)
  try {assert.deepEqual(await Array.fromAsync(check.read()), original)} finally {await check.close()}
  await readerPool.close()
  const unsupported = new DatabaseSync(dbPath)
  unsupported.exec('PRAGMA user_version=1'); unsupported.close()
  const deniedPool = new FileStorePool(1, root); pools.push(deniedPool)
  const denied = new FileStore(path, {}, deniedPool)
  try {await assert.rejects(Array.fromAsync(denied.read()), /Not a supported shared Berry journal/)}
  finally {await denied.close()}
})
