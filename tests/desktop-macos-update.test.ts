import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import fs, {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {syncBuiltinESMExports} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {SqliteStore} from '../adapters/stores/sqlite.ts'
import {createRecord} from '../machine/history/record.ts'
import {encode} from '../machine/memory/value.ts'
import {updateMacDesktop, macPath} from '../scripts/desktop-macos-update.ts'
import {inspectMacPackage} from '../scripts/macos-package.ts'
import {macPackage} from './fixtures/macos-package.ts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'berry-macos-update-')), original = macPackage(join(root, 'old'), 'old')
  const candidate = macPackage(join(root, 'new'), 'new'), destination = join(root, 'Applications/Berry.app')
  const data = join(root, 'profile/machine'), state = join(data, 'machine.sqlite')
  mkdirSync(data, {recursive: true})
  cpSync(original.app, destination, {recursive: true})
  const store = new SqliteStore(state)
  const record = encode(createRecord({version: 1, machineId: 'macos-update', sequence: 0, previous: null, values: [], events: []}, {}, () => false))
  store.initialize([{sequence: 0, record}]); store.close()
  writeFileSync(join(data, 'credentials.bin'), 'Keep private custody bytes', {mode: 0o600})
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const operations = {async copy(from: string, to: string) {cpSync(from, to, {recursive: true})}, async verify(_app: string) {}}
  const history = () => {
    const database = new DatabaseSync(state, {readOnly: true, allowExtension: false})
    try {return database.prepare('SELECT sequence, envelope FROM commits ORDER BY sequence').all()} finally {database.close()}
  }
  return {root, data, state, original, candidate, destination, operations, history, before: history()}
}

test('macOS publication holds the shared History fence, preserves custody and verifies before stopping', {skip: process.platform === 'win32'}, async t => {
  const f = fixture(t), nativeRename = fs.renameSync
  let stopped = false, fenced = false, restarted = false
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === macPath(f.destination)) {
      const writer = new DatabaseSync(f.state + '.lock')
      try {assert.throws(() => writer.exec('BEGIN EXCLUSIVE'), /locked/); fenced = true} finally {writer.close()}
    }
    return nativeRename(from, to)
  })
  syncBuiltinESMExports()
  try {
    const receipt = await updateMacDesktop(f.candidate.app, f.destination, f.state, async () => {
      assert.equal(inspectMacPackage(f.destination).identity, f.original.receipt.identity)
      assert.ok(existsSync(join(f.data, '.berry-desktop-pending.json')))
      stopped = true
    }, {expectedInstalled: f.original.receipt.identity, restart: async candidate => {
      assert.ok(stopped && fenced)
      assert.equal(candidate, f.candidate.receipt.identity)
      const writer = new DatabaseSync(f.state + '.lock')
      try {writer.exec('BEGIN EXCLUSIVE')} finally {writer.close()}
      restarted = true
      return {controlled: true}
    }}, f.operations)
    assert.equal(receipt.installed, f.candidate.receipt.identity)
    assert.equal(receipt.backup, null)
    assert.ok(restarted)
    assert.equal(existsSync(join(f.data, '.berry-desktop-pending.json')), false)
    assert.deepEqual(f.history(), f.before)
    assert.equal(readFileSync(join(f.data, 'credentials.bin'), 'utf8'), 'Keep private custody bytes')
  } finally {t.mock.restoreAll(); syncBuiltinESMExports()}
})

test('macOS interrupted namespace replacement and a second failed stop retain the original bundle for a verified retry', {skip: process.platform === 'win32'}, async t => {
  const f = fixture(t), nativeRename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    const result = nativeRename(from, to)
    if (String(from) === macPath(f.destination) && String(to).endsWith('/previous.app')) throw new Error('Injected interruption after retirement')
    return result
  })
  syncBuiltinESMExports()
  try {await assert.rejects(updateMacDesktop(f.candidate.app, f.destination, f.state, async () => {}, {}, f.operations), /Injected interruption/)}
  finally {t.mock.restoreAll(); syncBuiltinESMExports()}
  assert.equal(existsSync(f.destination), false)
  const marker = join(f.data, '.berry-desktop-pending.json'), first = JSON.parse(readFileSync(marker, 'utf8'))
  assert.equal(inspectMacPackage(join(first.stage, 'previous.app')).identity, f.original.receipt.identity)
  await assert.rejects(updateMacDesktop(f.candidate.app, f.destination, f.state, async () => {throw new Error('Injected stop failure')}, {}, f.operations), /Injected stop failure/)
  const second = JSON.parse(readFileSync(marker, 'utf8'))
  assert.equal(second.recovery, join(first.stage, 'previous.app'), 'A retry cannot lose the only verified prior bundle')
  const receipt = await updateMacDesktop(f.candidate.app, f.destination, f.state, async () => {}, {}, f.operations)
  assert.equal(receipt.installed, f.candidate.receipt.identity)
  assert.equal(inspectMacPackage(f.destination).identity, f.candidate.receipt.identity)
  assert.equal(existsSync(marker), false)
  assert.deepEqual(f.history(), f.before)
})

test('macOS rejects changed candidates and concurrent installation writers before stopping the target', {skip: process.platform === 'win32'}, async t => {
  const f = fixture(t)
  let stopped = false
  writeFileSync(join(f.candidate.app, 'Contents/MacOS/Berry'), 'Changed after the build receipt')
  await assert.rejects(updateMacDesktop(f.candidate.app, f.destination, f.state, async () => {stopped = true}, {}, f.operations), /changed/)
  assert.equal(stopped, false)
  assert.equal(inspectMacPackage(f.destination).identity, f.original.receipt.identity)
  const fresh = macPackage(join(f.root, 'fresh'), 'fresh')
  const lock = join(f.root, 'Applications/.Berry.app.install.lock')
  writeFileSync(lock, '', {mode: 0o600})
  const writer = new DatabaseSync(lock)
  try {
    writer.exec('BEGIN EXCLUSIVE'); writer.prepare('SELECT name FROM sqlite_schema').all()
    await assert.rejects(updateMacDesktop(fresh.app, f.destination, f.state, async () => {stopped = true}, {}, f.operations), /locked/)
  } finally {writer.close()}
  assert.equal(stopped, false)
  assert.deepEqual(f.history(), f.before)
})
