import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdtemp, rm, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {History} from '../runtime/history/history.ts'
import {State} from '../runtime/history/state.ts'
import {Content} from '../runtime/memory/content.ts'
import {PreparedFile} from '../runtime/memory/file.ts'

test('a stalled parent consumes an acknowledged SQLite receipt before expiring the connection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-storage-reply-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const timeoutMs = 1500
  const store = await SQLiteStore.open(join(directory, 'history.sqlite'), {entries: 8, valueBytes: 4096, pending: 2, timeoutMs})
  try {
    const journal = {kind: 'session' as const, id: 'first'}, scope = {runtime: 'runtime', journal}
    const history = new History(scope.runtime, store, store.limits)
    const accepted = await history.accept(journal, {request: 'accepted', generation: 0, claim: true, expected: 0, states: [], frames: [], content: []})
    // Stall the parent's check phase. The independent worker can return its
    // receipt, but the parent next reaches overdue timers before polling IPC.
    const reply = await new Promise<Awaited<ReturnType<typeof store.receipt>>>((resolve, reject) => setImmediate(() => {
      store.receipt(scope, 'accepted').then(resolve, reject)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, timeoutMs + 200)
    }))
    assert.deepEqual(reply, accepted)
    assert.deepEqual(await store.receipt(scope, 'accepted'), accepted)
  } finally {await store.close()}
})

test('cancelling a released inspection interrupts the pending read and preserves the cause through close', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-inspection-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite'), options = {entries: 8, valueBytes: 4096, pending: 2, timeoutMs: 5000}
  const writer = await SQLiteStore.open(path, options)
  let runtime: string
  try {runtime = await writer.runtimeId()} finally {await writer.close()}
  const store = await SQLiteStore.open(path, {...options, readOnly: 'immutable'})
  const controller = new AbortController(), reason = new Error('Inspection cancelled')
  await assert.rejects(async () => {
    try {
      await store.inspect(runtime, controller.signal, async sessions => {
        const page = sessions('', 1)
        controller.abort(reason)
        await page
        assert.fail('An interrupted page was delivered to the reader')
      })
    } finally {await store.close()}
  }, error => error === reason)
})

test('the SQLite writer drains concurrent proposals on close and isolates a refused publication', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-writer-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite'), options = {entries: 8, valueBytes: 4096, pending: 2, timeoutMs: 5000}
  const store = await SQLiteStore.open(path, options)
  const history = new History('runtime', store, store.limits)
  const journal = {kind: 'session' as const, id: 'first'}
  const write = {request: 'accepted', generation: 0, claim: true, expected: 0, states: [], frames: [], content: []}
  const content = new Content('private', options.valueBytes), other = {...journal, id: 'second'}
  try {
    // Publication fails after staging the content reference in this transaction.
    const invalid = history.accept(other, {...write, request: 'invalid', content: [content],
      files: [{root: content.ref, handle: 'absent'}]})
    const first = history.accept(journal, write), replay = history.accept(journal, write), second = history.accept(other, write)
    const scope = {runtime: 'runtime', journal: {...journal}}
    const receipt = store.receipt(scope, 'accepted')
    scope.journal.id = 'unrelated'
    const closing = store.close()
    await Promise.all([assert.rejects(invalid, /upload is unavailable/), first, replay, second, receipt, closing])
    assert.deepEqual(await first, await replay)
    assert.equal((await receipt)?.revision, 1)
  } finally {await store.close()}
  const reopened = await SQLiteStore.open(path, options)
  try {
    const retained = new History('runtime', reopened, reopened.limits)
    for (const id of [journal, other]) assert.equal((await retained.receipt(id, 'accepted'))?.revision, 1)
    assert.equal(await retained.receipt(other, 'invalid'), null)
    await assert.rejects(retained.contentByRef(other, [content.ref]), /unavailable/)
  } finally {await reopened.close()}
})

test('a competing SQLite writer can release its lock within the host write budget', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-writer-lock-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite')
  const store = await SQLiteStore.open(path, {entries: 8, valueBytes: 4096, pending: 2, timeoutMs: 8000})
  const other = new DatabaseSync(path)
  try {
    const history = new History('runtime', store, store.limits), session = {kind: 'session' as const, id: 'waiting'}
    other.exec('BEGIN IMMEDIATE')
    const write = history.accept(session, {request: 'start', generation: 0, claim: true, expected: 0, states: [], frames: [], content: []})
    const [receipt] = await Promise.all([write, delay(1400).then(() => other.exec('COMMIT'))])
    assert.deepEqual(await history.receipt(session, 'start'), receipt)
  } finally {other.close(); await store.close()}
})

test('SQLite refuses a new holder when existing bytes conflict with their address', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-dedup-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite'), store = await SQLiteStore.open(path, {entries: 8, valueBytes: 4096, pending: 2, timeoutMs: 5000})
  try {
    const history = new History('runtime', store, store.limits), journal = {kind: 'session' as const, id: 'original'}
    const bytes = Uint8Array.of(7), other = {...journal, id: 'other'}
    const prepare = (target: typeof journal) => history.prepareFile(target, (async function* () {yield bytes})(),
      {filename: 'sample', mediaType: 'application/octet-stream'}, t.signal)
    const file = await prepare(journal)
    const write = {request: 'publish', expected: 0, generation: 0, claim: true, states: [], frames: [], content: [file.content]}
    try {await history.accept(journal, {...write, files: [{root: file.content.ref, handle: file.handle!}]})}
    finally {await file.discard()}
    using db = new DatabaseSync(path)
    db.exec("UPDATE blobs SET data=x'00' WHERE codec IN (0, 1); UPDATE blobs SET data=x'00' WHERE codec=2")
    await assert.rejects(history.accept(other, write), /Stored content|size mismatch|identity mismatch|exceeds byte limit/i)
    await assert.rejects(prepare(other), /Stored chunk differs/)
    assert.equal(await history.receipt(other, write.request), null)
    assert.equal(db.prepare('SELECT hex(data) AS bytes FROM blobs WHERE codec=2').get()?.bytes, '00')
  } finally {await store.close()}
})

test('published and empty SQLite uploads can be released while a different writer holds the database', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-upload-release-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite'), store = await SQLiteStore.open(path, {entries: 8, valueBytes: 4096, pending: 2, timeoutMs: 5000})
  const scope = {runtime: 'runtime', journal: {kind: 'session' as const, id: 'one'}}
  try {
    const data = Uint8Array.of(7, 8, 9)
    const saved = await PreparedFile.capture((async function* () {yield data})(),
      {filename: 'sample', mediaType: 'application/octet-stream'}, data.length, t.signal, () => store.files.stage(scope))
    const history = new History(scope.runtime, store, store.limits)
    await history.accept(scope.journal, {request: 'publish', expected: 0, generation: 0, claim: false, states: [], frames: [],
      content: [saved.content], files: [{root: saved.content.ref, handle: saved.handle!}]})
    const shared = await store.files.stage(scope)
    await shared.append(0, data)
    await shared.discard()
    using writer = new DatabaseSync(path)
    writer.exec('BEGIN IMMEDIATE')
    await saved.discard()
    const range = {index: 0, size: data.length, offset: 0, length: data.length}
    const whole = await store.files.page(scope, saved.content.ref, range)
    assert.deepEqual(whole, data)
    whole.fill(0)
    const middle = await store.files.page(scope, saved.content.ref, {...range, offset: 1, length: 1})
    assert.deepEqual(new Uint8Array(middle.buffer), Uint8Array.of(8))
    await store.files.stage(scope)
    await store.close()
  } finally {await store.close()}
})

test('a process killed at SQLite commit recovers the State changes and their receipt together', async t => {
  const fixture = new URL('./fixtures/storage-process.ts', import.meta.url)
  for (const phase of ['before', 'during', 'after']) await t.test(phase, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-transaction-crash-'))
    t.after(() => rm(directory, {recursive: true, force: true}))
    const path = join(directory, 'history.sqlite')
    const child = spawnSync(process.execPath, ['--import', fixture.href, fileURLToPath(fixture), path], {
      env: {...process.env, BERRY_TEST_STORAGE_CRASH: phase}, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    })
    assert.ifError(child.error)
    assert.equal(child.stdout.trim(), 'interrupt ' + phase, child.stderr)
    assert.notEqual(child.status, 0)
    if (phase === 'during') assert.ok((await stat(path + '-wal')).size > 64 * 1024, 'Uncommitted pages reached disk')

    const store = await SQLiteStore.open(path, {entries: 8, valueBytes: 512 * 1024, pending: 4, timeoutMs: 5000})
    try {
      const state = new State(new History('runtime', store, store.limits), 'settings')
      assert.equal((await state.receipt('baseline'))?.revision, 1)
      const committed = phase === 'after'
      assert.equal((await state.receipt('update'))?.revision ?? null, committed ? 2 : null)
      const [value, payload] = (await state.read(['value', 'payload'])).entries
      assert.equal(value?.value, committed ? 'accepted' : 'original')
      assert.equal(typeof payload?.value === 'string' ? payload.value.length : null, committed ? 256 * 1024 : null)
    } finally {await store.close()}
  })
})

test('every SQLite foreign key to blobs(id) is indexed for fast session release', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-fk-index-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite')
  const store = await SQLiteStore.open(path, {entries: 8, valueBytes: 4096, pending: 4, timeoutMs: 5000})
  try {
    using db = new DatabaseSync(path, {readOnly: true})
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").all() as {name: string}[]
    for (const {name: table} of tables) {
      const fks = db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as {table: string; from: string; to: string}[]
      const indexes = db.prepare(`PRAGMA index_list("${table}")`).all() as {name: string; partial: number}[]
      const leading = new Set<string>()
      for (const idx of indexes) {
        const first = (db.prepare(`PRAGMA index_info("${idx.name}")`).all() as {seqno: number; name: string | null}[])[0]
        if (first?.name) leading.add(first.name)
      }
      const pkCols = (db.prepare(`PRAGMA table_info("${table}")`).all() as {name: string; pk: number}[]).filter(c => c.pk === 1)
      if (pkCols.length === 1) leading.add(pkCols[0]!.name)
      for (const fk of fks) {
        if (fk.table === 'blobs' && fk.to === 'id') {
          assert.ok(leading.has(fk.from), `Foreign key ${table}(${fk.from}) -> blobs(id) lacks an index`)
        }
      }
    }
    const history = new History('runtime', store, store.limits)
    const big = {kind: 'session' as const, id: 'big-session'}
    const other = {kind: 'session' as const, id: 'other-session'}
    let rev = 0
    for (let i = 0; i < 400; i++) {
      const body = new Content({n: i}, 4096)
      await history.accept(big, {request: 'r-' + i, expected: rev++, generation: 0, claim: false, states: [],
        frames: [{entity: 'call', id: 'big-session/call/' + (i + 1), status: 'completed', deadline: 9999999999999, content: body}],
        content: [body]})
    }
    const otherBody = new Content({keep: true}, 4096)
    await history.accept(other, {request: 'keep', expected: 0, generation: 0, claim: false, states: [],
      frames: [{entity: 'call', id: 'other-session/call/1', status: 'completed', deadline: 9999999999999, content: otherBody}],
      content: [otherBody]})
    const started = performance.now()
    await history.release(big.id, rev, null)
    const elapsedMs = performance.now() - started
    assert.ok(elapsedMs < 2000, `Expected fast indexed release, took ${elapsedMs.toFixed(1)}ms`)
  } finally {await store.close()}
})

test('new SQLite stores enable incremental auto_vacuum and reclaim space when sessions are released', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-vacuum-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite')
  const store = await SQLiteStore.open(path, {entries: 32, valueBytes: 65536, pending: 4, timeoutMs: 5000})
  try {
    const history = new History('runtime', store, store.limits)
    const session = {kind: 'session' as const, id: 'reclaim'}
    let rev = 0
    for (let i = 0; i < 64; i++) {
      const body = new Content({i, payload: randomBytes(6000).toString('base64')}, 65536)
      await history.accept(session, {request: 'r-' + i, expected: rev++, generation: 0, claim: false, states: [],
        frames: [{entity: 'call', id: 'reclaim/call/' + (i + 1), status: 'completed', deadline: 9999999999999, content: body}],
        content: [body]})
    }
    await store.close()
    const before = (await stat(path)).size
    const reopened = await SQLiteStore.open(path, {entries: 32, valueBytes: 65536, pending: 4, timeoutMs: 5000})
    try {
      await new History('runtime', reopened, reopened.limits).release(session.id, rev, null)
    } finally {await reopened.close()}
    const after = (await stat(path)).size
    using db = new DatabaseSync(path, {readOnly: true})
    assert.equal(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum, 2)
    assert.equal(db.prepare('PRAGMA freelist_count').get()?.freelist_count, 0)
    assert.ok(after < before / 2, `Expected file to shrink after release: before=${before}, after=${after}`)
  } finally {await store.close()}
})
