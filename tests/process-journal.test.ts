import {test} from 'node:test'
import assert from 'node:assert/strict'
import {copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {createConnection} from 'node:net'
import {createServer, request} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {OwnerJournal, ownerReleased, type OwnerIdentity, type OwnerState} from '../adapters/computer/owner.ts'
import {ProcessOwners} from '../adapters/computer/process-owners.ts'
import {OwnerAdmission} from '../adapters/computer/owner-admission.ts'
import {Refusal} from '../adapters/refusal.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Content} from '../runtime/memory/content.ts'

const identity: OwnerIdentity = {role: 'command', token: 'a'.repeat(64), version: 'journal-test', context: {cwd: '/', deadline: null}}
const state = (cursor: number): OwnerState => ({token: identity.token, version: identity.version, offset: 0, finished: false,
  observation: {stdout: '', stderr: '', cursor, more: false, state: 'running', exitCode: null, signal: null, timedOut: false, truncated: false}})
const page = (after: number, text = 'x'.repeat(4096)) => ({after, cursor: after + 1, stdout: text, stderr: ''})

test('parallel commands skip occupied journals and listeners during inventory collection', {timeout: 15000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-owner-inventory-'))
  const owners = join(root, 'owners')
  const computer = new LocalComputerResource('computer', {}, new SystemClock(), undefined, undefined, owners)
  let requests = 0
  const server = createServer((_, response) => {requests++; response.end()})
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await computer.close()
    await rm(root, {recursive: true, force: true})
  })
  const port = (server.address() as {port: number}).port
  const path = (i: number) => join(owners, i.toString(16).padStart(64, '0'))
  await mkdir(owners, {mode: 0o700})
  for (let i = 0; i < 128; i++) {
    await mkdir(path(i), {mode: 0o700})
    const record = i === 0 ? {...identity, port} : identity
    await writeFile(join(path(i), 'owner.json'), JSON.stringify(record), {mode: 0o600})
    if (i) {
      await copyFile(join(path(0), 'journal.sqlite'), join(path(i), 'journal.sqlite'))
      continue
    }
    const journal = await OwnerJournal.create(path(i), record, t.signal)
    journal.write({...state(0), finished: true, observation: {...state(0).observation, state: 'exited', exitCode: 0}}, [])
    journal.close()
  }
  const writer = new DatabaseSync(join(path(1), 'journal.sqlite'))
  writer.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
  try {
    await Promise.all(['one', 'two'].map(async name => {
      const handle = await computer.own(name, {command: process.execPath, args: ['-e', 'console.log(42)'], cwd: root,
        timeout: 5000, bytes: 65536}, [], t.signal)
      await handle.done
      assert.equal((await handle.read(0)).stdout.trim(), '42')
    }))
    assert.equal(requests, 0)
    for (const i of [0, 1]) await readFile(join(path(i), 'owner.json'))
    assert.ok((await readdir(owners)).length < 128)
  } finally {writer.close()}
})

test('a process reservation timeout refuses the launch before dispatch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-reservation-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  let time = 0
  const clock = {now: () => time, async wait() {time = Number.MAX_SAFE_INTEGER}}
  await OwnerAdmission.reserve(root, clock, async () => {
    await assert.rejects(OwnerAdmission.reserve(root, clock, async () => assert.fail('dispatched')), Refusal)
  })
})

test('journal contention yields to its original writer without losing terminal evidence or ignoring cancellation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-journal-contention-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directory = join(root, new Content('original', 1024).ref.slice(7))
  await mkdir(directory, {mode: 0o700})
  await writeFile(join(directory, 'owner.json'), JSON.stringify(identity), {mode: 0o600})
  const journal = await OwnerJournal.create(directory, identity, t.signal)
  journal.write({...state(1), finished: true, observation: {...state(1).observation, output: '', state: 'exited', exitCode: 0}},
    [{...page(0, 'accepted'), output: 'accepted'}])
  journal.close()
  const lock = new DatabaseSync(join(directory, 'journal.sqlite'))
  lock.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
  try {
    const signal = AbortSignal.timeout(50)
    await assert.rejects(OwnerJournal.open(directory, identity, signal), error => error === signal.reason || (error as Error).cause === signal.reason)
    const admission = AbortSignal.timeout(50)
    await assert.rejects(OwnerJournal.create(directory, identity, admission), error => error === admission.reason || (error as Error).cause === admission.reason)
  } catch (error) {lock.close(); throw error}
  // The event loop must remain available for the original lock to be released.
  const released = delay(50).then(() => lock.close())
  try {
    const writer = await OwnerJournal.create(directory, identity, t.signal)
    writer.close()
    const owners = new ProcessOwners(root, {version: identity.version, package: 'computer', directory: root, environment: {}}, new SystemClock())
    const process = await owners.attach('original')
    await process.done
    assert.equal(process.status.state, 'exited')
    assert.equal(process.cleanupFailure, undefined)
    assert.equal((await process.read(0)).output, 'accepted')
    assert.equal((await process.read(1)).output, '')
  } finally {await released}
})

test('journal admission preserves invalid storage and never retries corruption as contention', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-invalid-journal-')), path = join(directory, 'journal.sqlite')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const bytes = Buffer.alloc(4096, 65)
  await writeFile(path, bytes, {mode: 0o600})
  const signal = AbortSignal.timeout(1000)
  await assert.rejects(OwnerJournal.create(directory, identity, signal), error => (error as {errcode?: number}).errcode === 26)
  assert.equal(signal.aborted, false)
  assert.deepEqual(await readFile(path), bytes)
})

test('owner shutdown cancels incomplete requests and cannot acknowledge release before SQLite closes', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-journal-release-')), owners = join(directory, 'owners')
  const clock = new SystemClock(), computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, owners)
  const id = 'release-witness', owned = join(owners, new Content(id, 1024).ref.slice(7)), release = join(owned, 'release-journal')
  t.after(async () => {
    await writeFile(release, '').catch(() => {})
    await computer.close()
    await rm(directory, {recursive: true, force: true})
  })
  const previous = process.execArgv
  process.execArgv = [...previous, '--import', fileURLToPath(new URL('./fixtures/owner-journal-close.ts', import.meta.url))]
  let retained: OwnerIdentity
  try {
    const handle = await computer.own(id, {command: process.execPath, args: ['-e', "process.stdout.write('accepted output'); setInterval(() => {}, 1000)"],
      cwd: directory, timeout: 10000, bytes: 1048576})
    // Owning the process does not mean its program has written anything yet.
    // The shutdown witness must first observe the output it requires retained.
    await t.waitFor(async () => assert.equal((await handle.read(0)).stdout, 'accepted output'), {timeout: 5000})
    retained = JSON.parse(await readFile(join(owned, 'owner.json'), 'utf8')) as OwnerIdentity
    const incomplete = request({host: '127.0.0.1', port: retained.port!, method: 'POST', headers: {
      Authorization: 'Bearer ' + retained.token, Expect: '100-continue', 'Content-Length': '1000',
    }})
    t.after(() => incomplete.destroy())
    const interrupted = new Promise<Error>(resolve => incomplete.once('error', resolve))
    const admitted = once(incomplete, 'continue', {signal: AbortSignal.timeout(2000)})
    incomplete.flushHeaders()
    await admitted
    incomplete.write('{')
    await handle.stop()
    await handle.done
    await t.waitFor(() => readFile(join(owned, 'closing-journal'), 'utf8'), {timeout: 10000})
    assert.equal((await interrupted as NodeJS.ErrnoException).code, 'ECONNRESET')
  } finally {process.execArgv = previous}
  const endpoint = createConnection({host: '127.0.0.1', port: retained.port!})
  try {await once(endpoint, 'connect', {signal: AbortSignal.timeout(2000)})}
  finally {endpoint.destroy()}
  const cancelled = AbortSignal.timeout(100)
  await assert.rejects(ownerReleased(retained, clock, cancelled), error => error === cancelled.reason)
  await writeFile(release, '')
  await ownerReleased(retained, clock, t.signal)
  const journal = await OwnerJournal.open(owned, retained, t.signal)
  try {
    assert.equal(journal.state.finished, true)
    assert.equal(journal.read(0).stdout, 'accepted output')
  } finally {journal.close()}
})

test('automatic SQLite rollback preserves the original error and never acknowledges lost output or a discarded prefix', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-journal-rollback-'))
  const journal = await OwnerJournal.create(root, identity, t.signal), inspect = new DatabaseSync(join(root, 'journal.sqlite'))
  t.after(async () => {inspect.close(); journal.close(); await rm(root, {recursive: true, force: true})})
  journal.write(state(1), [page(0, 'accepted')])
  inspect.exec("CREATE TRIGGER refuse_output BEFORE INSERT ON output BEGIN SELECT RAISE(ROLLBACK, 'Output rollback witness'); END")
  assert.throws(() => journal.write(state(2), [page(1, 'uncommitted')]), /Output rollback witness/)
  assert.equal(journal.state.observation.cursor, 1)
  assert.equal(journal.read(0).stdout, 'accepted')
  inspect.exec('DROP TRIGGER refuse_output')
  journal.write(state(2), [page(1, 'next')])
  inspect.exec("CREATE TRIGGER refuse_discard BEFORE DELETE ON output BEGIN SELECT RAISE(ROLLBACK, 'Prefix rollback witness'); END")
  assert.throws(() => journal.discard(1), /Prefix rollback witness/)
  assert.equal(journal.state.offset, 0)
  assert.equal(journal.read(0).stdout, 'acceptednext')
  inspect.exec('DROP TRIGGER refuse_discard')
  journal.discard(1)
  assert.equal(journal.state.offset, 1)
})

test('process acknowledgement retains the unread suffix without rewriting its rows', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-journal-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const journal = await OwnerJournal.create(root, identity, t.signal)
  const count = 2304 // Nine MiB is admitted output, above the former JSON reader bound.
  try {
    journal.write(state(count), Array.from({length: count}, (_, i) => page(i)))
    assert.ok(Buffer.byteLength(JSON.stringify(journal.state)) < 1024, 'Status size is independent of pending output')
    const database = new DatabaseSync(join(root, 'journal.sqlite'), {allowExtension: false})
    try {
      // Independent storage witness: touching an unread row makes the operation
      // fail, even when its bytes and the final projection would be unchanged.
      database.exec(`CREATE TRIGGER retain_unread BEFORE UPDATE ON output BEGIN SELECT RAISE(ABORT, 'Unread output was rewritten'); END;
        CREATE TRIGGER keep_unread BEFORE DELETE ON output WHEN OLD.cursor>16 BEGIN SELECT RAISE(ABORT, 'Unread output was deleted'); END;
        CREATE TRIGGER no_reinsert BEFORE INSERT ON output BEGIN SELECT RAISE(ABORT, 'Output was reinserted'); END`)
      journal.discard(16)
      journal.discard(16)
      assert.equal(journal.state.offset, 16)
      assert.throws(() => journal.read(15), /cursor/)
      assert.equal(journal.read(17).stdout, 'x'.repeat(1024 * 1024), 'Producer positions remain readable independently of past read pages')
    } finally {database.close()}
    const expected = (count - 16) * 4096
    let bytes = 0, cursor = 16
    for (;;) {
      const next = journal.read(cursor)
      bytes += Buffer.byteLength(next.stdout)
      cursor = next.cursor
      if (!next.more) break
    }
    assert.equal(bytes, expected)
    assert.equal(cursor, count)
  } finally {journal.close()}
  const reopened = await OwnerJournal.open(root, identity)
  try {assert.equal(reopened.state.offset, 16); assert.equal(reopened.read(17).stdout.length, 1024 * 1024)}
  finally {reopened.close()}
})

test('failed process output acceptance cannot publish a partial suffix or move its cursor', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-journal-failure-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const journal = await OwnerJournal.create(root, identity, t.signal)
  try {
    journal.write(state(1), [page(0, 'accepted')])
    assert.throws(() => journal.write(state(3), [page(1, 'uncommitted'), page(9, 'gap')]), /contiguous/)
    assert.equal(journal.cursor, 1)
    assert.equal(journal.read().stdout, 'accepted')
  } finally {journal.close()}
  const reopened = await OwnerJournal.open(root, identity)
  try {assert.equal(reopened.cursor, 1); assert.equal(reopened.read().stdout, 'accepted')}
  finally {reopened.close()}
})

test('retained terminal screens preserve revision validation without requiring a pipe output row', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-screen-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const journal = await OwnerJournal.create(root, identity, t.signal)
  try {
    const screen = {cols: 20, rows: 5, x: 0, y: 0, lines: ['original screen'], ansi: 'original screen'}
    journal.write({...state(4), offset: 4, observation: {...state(4).observation, screen}})
    assert.deepEqual(journal.read(0).screen, screen)
    assert.deepEqual(journal.read(4).screen, screen)
    for (const after of [-1, 1.5, 5]) assert.throws(() => journal.read(after), /cursor/)
  } finally {journal.close()}
})

test('opening an unsupported process journal preserves its bytes without creating another format', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-journal-unsupported-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await writeFile(join(root, 'owner.json'), JSON.stringify(identity), {mode: 0o600})
  const original = JSON.stringify({...state(1), pages: [{after: 0, value: {...state(1).observation, stdout: 'accepted'}}]})
  await writeFile(join(root, 'journal.json'), original, {mode: 0o600})
  await assert.rejects(OwnerJournal.open(root, identity), {code: 'ENOENT'})
  assert.equal(await readFile(join(root, 'journal.json'), 'utf8'), original)
  assert.deepEqual((await readdir(root)).sort(), ['journal.json', 'owner.json'])
})

for (const file of ['journal.json', 'unrecognized-evidence']) test(`an occupied process slot cannot relaunch over ${file}`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-occupied-')), directory = join(root, new Content('original', 1024).ref.slice(7))
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(directory, {mode: 0o700})
  await writeFile(join(directory, file), 'original evidence')
  const owners = new ProcessOwners(root, {version: identity.version, package: 'computer', directory: root, environment: {}}, new SystemClock())
  await assert.rejects(owners.start('original', {command: 'must-not-run', cwd: root, timeout: 1000, bytes: 1024}, [], []), /incomplete evidence/)
  assert.deepEqual(await readdir(directory), [file])
  assert.equal(await readFile(join(directory, file), 'utf8'), 'original evidence')
})
