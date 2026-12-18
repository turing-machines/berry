import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp, mkdtempDisposable, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {RetainedBindingUnavailable} from './linking/retained-binding-unavailable.ts'
import {Session, type SessionView} from './control/session/session.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {setImmediate as turn} from 'node:timers/promises'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import type {Executor, InvocationContext} from './control/executor.ts'
import {receiptUnavailable, type Outcome} from './control/outcome.ts'
import {decodeCallFrame} from './control/call/record.ts'
import {assembleControl} from './runtime.ts'
import {History} from './history/history.ts'
import {HistoryExpired} from './history/history-expired.ts'
import {generation, type GenerationInput} from './models/generation.ts'
import {CommitRefused, type Store} from './history/store.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Value} from './memory/value.ts'
import {sqliteWriterTimeoutMs} from '../host/execution-limits.ts'
import {Logger} from '../utils/log.ts'
import {Content} from './memory/content.ts'

const options = {entries: 32, valueBytes: 65536, pending: 16, timeoutMs: sqliteWriterTimeoutMs} as const

test('durable admission captures its State predicate and replays equivalent key order', {timeout: 10000}, async t => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-admission-state-'))
  await using resources = new AsyncDisposableStack()
  const store = resources.adopt(await SQLiteStore.open(join(directory.path, 'state.db'), options), db => db.close())
  const history = new History('admission', store, options)
  const runtime = assembleControl({id: history.runtimeId, history, identify: randomUUID,
    clock: {now: Date.now, wait: (ms, signal) => delay(ms, undefined, {signal})},
    limits: {receipts: 8, sessions: 2, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
    bindings: [{id: 'entry', body: null, executor: {release: async () => {}, execute: async () => ({status: 'completed', value: null})}}]})
  resources.defer(async () => {await runtime.close()})
  const access = {id: 'order', persist: true, permissions: ['entry'], deadline: Date.now() + 10000}
  const first = {key: 'a', version: 0, content: new Content(1, options.valueBytes)}
  const second = {...first, key: 'b'}
  const state = {namespace: 'work', expected: 0, changes: [second, first]}
  const opening = runtime.start('entry', null, access, undefined, t.signal, {state})
  state.changes.splice(0, 2, {...first, key: 'substituted'})
  const admitted = await opening
  await admitted.attachment!.done
  const snapshot = await history.read('work', ['a', 'b', 'substituted'])
  assert.deepEqual(snapshot.entries.map(entry => entry.version), [1, 1, 0])
  const start = (changes: typeof state.changes) => runtime.start('entry', null, access, undefined, t.signal, {state: {...state, changes}})
  assert.deepEqual((await start([first, second])).receipt, admitted.receipt)
  await assert.rejects(start([first]), /different admission/)
})

test('releasing an observed terminal session joins local cleanup before expiring its history', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-release-'))
  const store = await SQLiteStore.open(join(directory, 'state.db'), {...options, pending: 8})
  const history = new History('release', store, store.limits)
  const cleaning = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const running = Promise.withResolvers<void>(), complete = Promise.withResolvers<void>()
  const runtime = assembleControl({id: history.runtimeId, history, identify: randomUUID,
    clock: {now: Date.now, wait: (ms, signal) => delay(ms, undefined, {signal})},
    limits: {receipts: 4, sessions: 1, calls: 1, dispatches: 1, cleanupMs: 3000, valueBytes: 8192, io: {messages: 1, bytes: 1024}},
    bindings: [{id: 'entry', body: null, executor: {async execute() {running.resolve(); await complete.promise; return {status: 'completed', value: null}},
      async release() {}, async releaseRetained() {cleaning.resolve(); await finish.promise}}}]})
  t.after(async () => {complete.resolve(); finish.resolve(); await runtime.close(); await store.close(); await rm(directory, {recursive: true, force: true})})
  const {sessionId: id} = await runtime.start('entry', null, {id: 'terminal', persist: true, permissions: ['entry'], deadline: Date.now() + 10000})
  await running.promise
  complete.resolve()
  await cleaning.promise
  assert.equal((await runtime.read(id)).status, 'completed')
  const release = runtime.release(id)
  try {assert.equal((await runtime.read(id)).status, 'completed')}
  finally {finish.resolve()}
  await release
  await assert.rejects(runtime.read(id), HistoryExpired)
})

test('a session reopens past one checkpoint page with its last input allowance intact', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-input-allowance-'))
  const store = await SQLiteStore.open(join(directory, 'state.db'), {...options, entries: 16, pending: 8})
  let waiting = Promise.withResolvers<void>(), effects = 0
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write(record) {if (record.name === 'call.suspended') waiting.resolve()}}})
  const executor: Executor = {async release() {}, async execute(ctx) {
    if (ctx.input === 'leaf') {effects++; return {status: 'completed', value: null}}
    if (ctx.resumption?.operation === 'io.read') {
      if (ctx.resumption.message.done) return {status: 'completed', value: null}
      for (let i = 0; i < 2; i++) assert.equal((await (await ctx.call('entry', 'leaf')).wait()).status, 'completed')
      await assert.rejects(ctx.call('entry', 'leaf'), /budget/)
    }
    return {continuation: {position: 'read', state: null}, wait: {operation: 'io.read'}}
  }}
  const configuration = {id: 'input', identify: randomUUID, log, history: new History('input', store, store.limits),
    clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
    limits: {receipts: 16, sessions: 1, calls: 2, dispatches: 4, valueBytes: 8192, cleanupMs: 100, io: {messages: 2, bytes: 1024}},
    bindings: [{id: 'entry', body: null, imports: {entry: 'entry'}, executor}]}
  let runtime = assembleControl(configuration)
  t.after(async () => {await runtime.close(); await store.close(); await rm(directory, {recursive: true, force: true})})
  const grant = {scope: 'owner', permissions: ['entry'], deadline: Date.now() + 30000}
  const {sessionId: id} = await runtime.start('entry', null, {...grant, id: 'chat', persist: true})
  await waiting.promise
  for (let n = 0; n < 10; n++) {
    waiting = Promise.withResolvers<void>()
    await runtime.send(id, n, 'input-' + n)
    await waiting.promise
  }
  await runtime.suspend(id)
  await runtime.close()
  const bounded = new History('input', store, {entries: 1, valueBytes: 1})
  const pages = t.mock.method(store, 'checkpoint')
  await assert.rejects(bounded.checkpoint({kind: 'session', id}, 'complete', undefined, t.signal), /exceeds byte limit/)
  assert.equal(pages.mock.callCount(), 1, 'An oversized frame must refuse recovery before fetching another page')
  runtime = assembleControl(configuration)
  const client = runtime.connect({...grant, entries: ['entry'], deleteSessions: true})
  pages.mock.restore()
  const stop = new AbortController()
  const wait = t.mock.method(configuration.clock, 'wait', async (ms: number, signal: AbortSignal) => {
    if (!ms) stop.abort()
    await delay(ms, undefined, {signal})
  })
  await assert.rejects(runtime.resume(id, 'suspended', stop.signal), {name: 'AbortError'})
  wait.mock.restore()
  const session = await runtime.resume(id)
  assert.deepEqual(session.view.callBudget, {limit: 2, used: 2})
  assert.equal(effects, 20)
  await session.send(9, 'input-9')
  await session.endInput()
  const result = await session.done
  assert.equal(result.thread.call.outcome?.status, 'completed')
  assert.equal(result.callBudget.used, 2)
  assert.equal(effects, 20, 'Neither replay nor EOF admitted another unit of work')
  const read = store.checkpoint.bind(store)
  t.mock.method(store, 'checkpoint', async (...args: Parameters<typeof read>) => {
    const page = await read(...args)
    await configuration.history.accept({kind: 'session', id}, {request: 'after-custody-read',
      expected: page.revision, generation: page.generation, claim: false, frames: [], states: [], content: []})
    return page
  }, {times: 1})
  await assert.rejects(client.deleteSession(id), /revision conflict/i)
  await client.deleteSession(id)
  await assert.rejects(runtime.read(id), HistoryExpired)
})

test('a confirmed refusal survives suspension with the original Call, budget and retry deadline', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-call-retry-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const store = await SQLiteStore.open(join(directory, 'state.db'), {...options, pending: 8})
  t.after(() => store.close())
  let time = 100, effects = 0
  const attempts: [string, number][] = [], waiting = Promise.withResolvers<void>()
  const retries: number[] = []
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write(record) {
      if (record.name === 'operation.started' && record.attributes.operation === 'call.retry.wait') waiting.resolve()
      if (record.name === 'call.retry.wait') retries.push(Number(record.attributes.attempt))
    }}})
  const configuration = {id: 'retry', identify: randomUUID, history: new History('retry', store, store.limits), log,
    clock: {now: () => time, async wait(ms: number, signal: AbortSignal) {
      await delay(ms, undefined, {signal})
      if (ms === 1) time++
    }},
    limits: {receipts: 8, sessions: 1, calls: 1, dispatches: 1, cleanupMs: 100, valueBytes: 8192, io: {messages: 1, bytes: 1024}},
    bindings: [{id: 'effect', body: null, executor: {async release() {}, async execute(ctx) {
      attempts.push([ctx.id, ctx.attempt])
      if (ctx.attempt <= 5) return {retryAt: ctx.attempt === 1 ? 10000 : time + 1,
        retryMode: 'admission', failure: 'Private failure', reason: 'Busy'}
      effects++
      return {status: 'completed', value: ctx.input}
    }} satisfies Executor}]}
  const first = assembleControl(configuration)
  t.after(() => first.close())
  const {sessionId: id, attachment} = await first.start('effect', 'original', {id: 'job', persist: true, permissions: ['effect'], deadline: 20000})
  await waiting.promise
  // Accepting a file records the Call's grant while its retry is asleep.
  await first.send(id, null, 'attachment', [{at: '', filename: 'note.txt', mediaType: 'text/plain',
    source: (async function* () {yield Buffer.from('original note')})()}], t.signal)
  assert.equal(attachment!.view.thread.call.timer, null)
  const retry = {attempt: 2, at: 10000, reason: 'Busy'}
  assert.deepEqual(attachment!.view.thread.call.retry, retry)
  const reader = attachment!.observePorts(false)
  assert.deepEqual(await reader.read(t.signal), {done: false, type: 'retry', value: retry})
  await first.suspend(id)
  await first.close()
  const second = assembleControl(configuration)
  t.after(() => second.close())
  assert.deepEqual((await second.pending(null, 1)).entries, [])
  time = 10000
  const [due] = (await second.pending(null, 1)).entries
  assert.equal(due?.deadline, time)
  const result = await (await second.resume(id)).done
  assert.equal(result.callBudget.used, 1)
  assert.deepEqual(result.thread.call.outcome, {status: 'completed', value: 'original'})
  assert.deepEqual(attempts, [1, 2, 3, 4, 5, 6].map(attempt => [result.thread.call.id, attempt]))
  assert.deepEqual(retries, [2, 2, 3, 4, 5, 6], 'Both activations wait for the same accepted attempt')
  assert.equal(effects, 1)
})

test('shutdown joins a late binding load and releases it without claiming or executing the session', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-load-cancellation-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const options = {entries: 32, valueBytes: 65536, pending: 8, timeoutMs: sqliteWriterTimeoutMs}
  const store = await SQLiteStore.open(join(directory, 'state.db'), options)
  t.after(() => store.close())
  const history = new History('loading', store, options), waiting = Promise.withResolvers<void>()
  let executions = 0
  const executor: Executor = {release: async () => {}, execute: async () => {
    executions++
    return {continuation: {position: 'input', state: null}, wait: {operation: 'io.read'}}
  }}
  const configuration = {id: 'loading', identify: randomUUID, history,
    clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
    limits: {receipts: 4, sessions: 1, calls: 1, dispatches: 1, cleanupMs: 1000, valueBytes: 8192, io: {messages: 1, bytes: 1024}}}
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
    sink: {write(record) {if (record.name === 'call.suspended') waiting.resolve()}}})
  const first = assembleControl({...configuration, log, bindings: [{id: 'entry', execution: 'fixture', body: null, executor}]})
  const session = (await first.start('entry', null, {id: 'original', persist: true, permissions: ['entry'], deadline: Date.now() + 8000})).attachment!
  await waiting.promise
  await first.close()
  const accepted = await first.read(session.view.id)
  const loading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let closes = 0
  const successor = assembleControl({...configuration, bindings: [], loading: {
    open: async (sources, signal) => {
      assert.equal(sources[0]!.execution, 'fixture')
      loading.resolve()
      await release.promise
      assert.equal(signal.aborted, true)
      return {bindings: [{id: 'entry', execution: 'fixture', body: null, executor}], close: async signal => {
        assert.equal(signal.aborted, false, 'Cleanup receives its own bounded lifetime')
        closes++
      }}
    },
  }})
  t.after(() => successor.close())
  const opening = successor.resume(session.view.id)
  const refused = assert.rejects(opening, /Control is closed/)
  try {
    await loading.promise
    const closing = successor.close()
    release.resolve()
    await refused
    await closing
    assert.equal(closes, 1)
    assert.equal(executions, 1)
    assert.equal(successor.active, 0)
    assert.deepEqual(await successor.read(session.view.id), accepted, 'Withdrawal before loading publication acquires no execution generation')
  } finally {release.resolve()}
})

test('late physical receipts release session capacity and History in borrower-before-supplier order', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-late-session-release-'))
  const store = await SQLiteStore.open(join(directory, 'history.db'), {...options, pending: 8})
  const history = new History('release', store, store.limits)
  const waiting = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  const rollback = Promise.withResolvers<void>()
  const borrower = Promise.withResolvers<void>(), supplier = Promise.withResolvers<void>()
  const closing = Promise.withResolvers<void>(), expired = Promise.withResolvers<void>()
  const config = {id: history.runtimeId, history, identify: randomUUID,
    clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
    limits: {receipts: 8, sessions: 1, calls: 2, dispatches: 1, cleanupMs: 100, valueBytes: 8192, io: {messages: 1, bytes: 1024}}}
  let resumed = false, loads = 0
  const unloaded: string[] = []
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
    sink: {write(record) {
      if (record.name === 'call.suspended') waiting.resolve()
      if (resumed && record.name === 'session.released') released.resolve()
    }}})
  const executor: Executor = {async execute(ctx) {
    if (ctx.resumption?.operation === 'call') return ctx.resumption.outcome
    return ctx.continuation ? {continuation: {position: 'borrow', state: null}, wait: {operation: 'call', binding: 'facility', input: null}}
      : {continuation: {position: 'input', state: null}, wait: {operation: 'io.read'}}
  }}
  const facility = {id: 'facility', body: null, executor: {async execute() {return {status: 'completed' as const, value: 'accepted'}}}, resource: {async open() {}, async close() {
    if (resumed) {closing.resolve(); await borrower.promise}
  }}}
  const model = {id: 'initial', body: {model: 'initial'}, executor: facility.executor}
  const selected = {id: 'selected', body: {model: 'selected'}, execution: 'fixture', executor: model.executor}
  const entry = {id: 'entry', imports: {facility: 'facility', model: model.id}, execution: 'fixture',
    body: {modelSlot: 'chat', modelImport: 'model'}, executor}
  const first = assembleControl({...config, log, bindings: [facility, model, entry], models: {
    list: async () => [], resolve: async () => ({binding: selected, provider: 'fixture', model: selected.id}),
  }})
  const next = assembleControl({...config, log, bindings: [facility, model], loading: {
    async open(sources) {
      if (++loads === 1) return {bindings: [], close: () => rollback.promise}
      const owner = sources[0]!.id === entry.id ? entry : selected
      return {bindings: [owner], async close(signal) {
        unloaded.push(owner.id)
        assert.equal(signal.aborted, false)
        if (owner === entry) return
        signal.addEventListener('abort', () => expired.resolve(), {once: true})
        await supplier.promise
      }}
    },
  }})
  t.after(async () => {
    rollback.resolve(); borrower.resolve(); supplier.resolve()
    try {await Promise.allSettled([first.close(), next.close()])}
    finally {await store.close(); await rm(directory, {recursive: true, force: true})}
  })
  await first.start('entry', null, {id: 'original', persist: true, permissions: ['entry', 'facility', model.id], deadline: Date.now() + 8000})
  await waiting.promise
  await first.configureSession('original', {model: {model: selected.id}}, t.signal)
  await first.close()
  resumed = true
  await assert.rejects(next.resume('original'), /restoration and release failed/i)
  assert.equal(next.idle, false)
  await assert.rejects(next.resume('original'), /already active/)
  await assert.rejects(next.start('facility', null, {permissions: ['facility'], deadline: Date.now() + 8000}), /capacity/)
  assert.equal(loads, 1)
  rollback.resolve()
  while (!next.idle) await delay(1, undefined, {signal: t.signal})
  const handle = await next.resume('original')
  await handle.send(null, 'resume')
  await closing.promise
  await assert.rejects(handle.done, /Session resource release deadline reached/)
  assert.equal(next.active, 1)
  assert.deepEqual(unloaded, [])
  borrower.resolve()
  await expired.promise
  assert.equal(next.active, 1)
  supplier.resolve()
  await released.promise
  assert.deepEqual(unloaded.sort(), [entry.id, selected.id])
  assert.equal(next.active, 0)
  assert.equal((await next.read('original')).status, 'completed')
  await next.release('original')
  await assert.rejects(next.read('original'), HistoryExpired)
})

test('all resident slots can be admitted together when the per-session command receipt budget is smaller', {timeout: 10000}, async t => {
  const gate = Promise.withResolvers<void>()
  const runtime = assembleControl({id: 'burst', identify: randomUUID,
    clock: {now: Date.now, wait: (ms, signal) => delay(ms, undefined, {signal})},
    limits: {receipts: 1, sessions: 3, calls: 1, dispatches: 3, cleanupMs: 1000, valueBytes: 8192, io: {messages: 1, bytes: 1024}},
    bindings: [{id: 'entry', body: null, executor: {async release() {}, async execute() {await gate.promise; return {status: 'completed', value: null}}}}]})
  t.after(async () => {gate.resolve(); await runtime.close()})
  const deadline = Date.now() + 5000
  const admissions = await Promise.all(['a', 'b', 'c'].map(id => runtime.start('entry', null, {id, deadline, permissions: ['entry']})))
  assert.equal(runtime.active, 3)
  gate.resolve()
  for (const admission of admissions) assert.equal((await admission.attachment!.done).thread.call.outcome?.status, 'completed')
})

test('session admission replays its original receipt without duplicate execution or activation', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-start-receipts-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const durable of [false, true]) {
    const path = join(directory, 'state.db')
    let store = durable ? await SQLiteStore.open(path, options) : undefined
    t.after(async () => {await store?.close()})
    let effects = 0, time = 1000
    const configuration = {id: 'start', identify: randomUUID,
      clock: {now: () => time, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
      limits: {receipts: 2, sessions: 1, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
      bindings: [{id: 'entry', body: null, executor: {release: async () => {}, execute: async (ctx: InvocationContext) => {
        effects++
        return {status: 'completed' as const, value: Number(ctx.input) + 2}
      }}}]}
    const history = store && new History('start', store, options)
    const first = assembleControl({...configuration, ...(history ? {history} : {})})
    const second = history ? assembleControl({...configuration, history}) : first
    if (store) {
      // Both owners observe absence before either claims creation. A lost reply
      // must reconcile only the winning activation, not authorize both bodies.
      const observed = Promise.withResolvers<void>(), read = store.admissionReceipt.bind(store), commit = store.commit.bind(store)
      let readers = 0, lost = false
      store.admissionReceipt = async (...args) => {
        const found = await read(...args)
        if (!found && ++readers <= 2) {
          if (readers === 2) observed.resolve()
          await observed.promise
        }
        return found
      }
      store.commit = async proposal => {
        const receipt = await commit(proposal)
        if (proposal.expected === 0 && !lost) {lost = true; throw new Error('Admission reply lost')}
        return receipt
      }
      t.after(() => observed.resolve())
    }
    const access = {id: '1', persist: durable, permissions: ['other', 'entry'], deadline: 5000}
    const admitted = await Promise.all([first.start('entry', 40, access), second.start('entry', 40, access)])
    assert.equal(admitted[0]!.sessionId, admitted[1]!.sessionId)
    assert.deepEqual(admitted[0]!.receipt, admitted[1]!.receipt)
    // A renamed API field must still replay the receipt already stored by build 9156.
    if (durable) assert.equal(admitted[0]!.receipt.input, 'sha256:150fc7dcb6c51a08d3ce6f7e9c446ca9c817e16ad8892b27cd3e39b6781c8803')
    const attachment = admitted.find(value => value.attachment)?.attachment
    assert.ok(attachment)
    assert.deepEqual((await attachment.done).thread.call.outcome, {status: 'completed', value: 42})
    assert.equal(effects, 1)
    const replay = await first.start('entry', 40, {...access, permissions: ['entry', 'other', 'entry']})
    assert.deepEqual(replay.receipt, admitted[0]!.receipt)
    assert.equal(replay.attachment, null)
    assert.equal(first.active + (second === first ? 0 : second.active), 0)
    await assert.rejects(first.start('entry', 41, access), /different admission/)
    await assert.rejects(first.start('other', 40, access), /different admission/)
    await assert.rejects(first.start('entry', 40, {...access, permissions: []}), /different admission/)
    await assert.rejects(first.start('entry', 40, {...access, deadline: 6000}), /different admission/)
    if (!durable) {
      const fresh = await first.start('entry', 1, {permissions: ['entry'], deadline: 5000})
      assert.notEqual(fresh.sessionId, admitted[0]!.sessionId, 'Generated identities do not reuse caller-owned identities')
      assert.equal((await fresh.attachment!.done).thread.call.outcome?.value, 3)
      await assert.rejects(first.start('entry', 1, {...access, id: 'third'}), /receipt capacity/)
      assert.deepEqual((await first.start('entry', 40, access)).receipt, admitted[0]!.receipt)
    }
    await first.close()
    if (second !== first) await second.close()
    if (store) {
      await store.close()
      store = await SQLiteStore.open(path, {...options, readOnly: true})
      time = 6000
      const reader = assembleControl({...configuration, bindings: [], history: new History('start', store, options)})
      const before = await store.checkpoint({runtime: 'start', journal: {kind: 'session', id: admitted[0]!.sessionId}}, options.entries)
      assert.deepEqual(await reader.start('entry', 40, access), {...replay, attachment: null})
      const observed = await reader.read(replay.sessionId)
      assert.deepEqual(observed.call.outcome, {status: 'completed', value: 42})
      assert.equal(observed.call.release, 'released')
      assert.equal(observed.revision, before.revision)
      assert.equal(observed.generation, before.generation)
      await assert.rejects(reader.read('another-runtime/1'), {reason: 'SESSION_NOT_FOUND'})
      await assert.rejects(reader.read('start/missing'), {reason: 'SESSION_NOT_FOUND'})
      assert.deepEqual(await store.checkpoint({runtime: 'start', journal: {kind: 'session', id: admitted[0]!.sessionId}}, options.entries), before)
      assert.equal(reader.active, 0, 'Expired admission replay needs no executable binding or ownership')
      assert.equal(effects, 1)
      await reader.close()
      assert.deepEqual(await reader.read(replay.sessionId), observed, 'Stopping execution does not close borrowed retained storage')
    }
  }
})

test('input receipts deduplicate concurrent delivery and survive consumption, unload and storage reopen', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-input-receipts-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const durable of [false, true]) {
    const path = join(directory, 'state.db')
    let store = durable ? await SQLiteStore.open(path, options) : undefined
    t.after(async () => {await store?.close()})
    let waiting = Promise.withResolvers<void>(), effects = 0
    const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
      sink: {write: record => {if (record.name === 'call.suspended') waiting.resolve()}}})
    const executor: Executor = {release: async () => {}, execute: async ctx => {
      let sum = Number(ctx.continuation?.state ?? 0)
      if (ctx.resumption?.operation === 'io.read') {
        if (ctx.resumption.message.done) return {status: 'completed', value: sum}
        effects++
        sum += Number(ctx.resumption.message.value)
      }
      return {continuation: {position: 'input', state: sum}, wait: {operation: 'io.read'}}
    }}
    const configuration = {id: 'receipts', identify: randomUUID, log,
      clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
      limits: {receipts: 2, sessions: 2, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
      bindings: [{id: 'entry', body: null, executor}]}
    let history = store && new History('receipts', store, options)
    let runtime = assembleControl({...configuration, ...(history ? {history} : {})})
    let session = (await runtime.start('entry', null, {id: 'original', persist: durable, permissions: ['entry'], deadline: Date.now() + 5000})).attachment!
    await waiting.promise
    const observed = await runtime.read(session.view.id)
    assert.equal(observed.call.phase, 'waiting')
    assert.equal(observed.call.suspension?.wait.operation, 'io.read')
    assert.equal(observed.call.outcome, null)
    assert.equal(observed.call.id, session.view.thread.call.id)
    if (store) {
      const commit = store.commit.bind(store)
      let lost = false
      store.commit = async proposal => {
        const receipt = await commit(proposal)
        if (proposal.input && !lost) {lost = true; throw new Error('Input acceptance reply lost')}
        return receipt
      }
    }
    waiting = Promise.withResolvers<void>()
    const input = runtime.resident(session.view.id).primaryCall.observePorts(true).read(t.signal)
    await runtime.suspendWaiting(t.signal, 1000)
    assert.equal(runtime.active, 1, 'An open port keeps the waiting session ready while capacity is free')
    const accepted = await Promise.all([runtime.send(session.view.id, 3, 'first'), runtime.send(session.view.id, 3, 'first')])
    await waiting.promise
    assert.equal((await input).value, 3)
    assert.deepEqual(accepted[0], accepted[1])
    assert.equal(effects, 1)
    assert.ok(session.view.revision > accepted[0]!.revision, 'Consumption advanced beyond the original input receipt')
    await assert.rejects(runtime.send(session.view.id, 9, 'first'), /different input/)

    if (store && history) {
      const id = session.view.id
      await runtime.suspendWaiting(t.signal, 1000)
      assert.equal(runtime.active, 0)
      await runtime.close()
      await store.close()
      store = await SQLiteStore.open(path, options)
      history = new History('receipts', store, options)
      runtime = assembleControl({...configuration, history})
      assert.deepEqual(await runtime.send(id, 3, 'first'), accepted[0])
      assert.equal(runtime.active, 0, 'Receipt replay performs no activation')
      const retained = await runtime.read(id)
      assert.deepEqual(Object.keys(retained.call.suspension!), ['wait'])
      assert.equal(retained.call.suspension?.wait.operation, 'io.read')
      assert.equal(runtime.active, 0, 'Reading a pending input does not activate or consume it')
      await assert.rejects(runtime.send(id, 9, 'first'), /different input/)
      session = await runtime.resume(id)
    }
    waiting = Promise.withResolvers<void>()
    await session.send(4, 'second')
    await waiting.promise
    if (!durable) {
      await assert.rejects(session.send(5, 'third'), /receipt capacity/)
      assert.deepEqual(await session.send(3, 'first'), accepted[0], 'A full receipt budget still answers original requests')
    }
    await session.endInput()
    assert.equal((await session.done).thread.call.outcome?.value, 7)
    assert.equal(effects, 2)
    assert.deepEqual(await session.send(3, 'first'), accepted[0], 'Completion does not invalidate accepted input')
    if (history) {
      assert.deepEqual(await runtime.send(session.view.id, 3, 'first'), accepted[0])
      assert.equal(runtime.active, 0)
      const journal = {kind: 'session' as const, id: session.view.id}
      const head = await history.checkpoint(journal, 1, [{entity: 'session', id: session.view.id}])
      const evs = await history.events(journal, {throughRevision: head.revision, descending: false, limit: options.entries, kinds: ['io.input']})
      assert.equal(evs.events.length, 2, 'Retries append no new input acceptance')
    }
    await runtime.close()
    if (!durable) await assert.rejects(runtime.read(session.view.id), {reason: 'SESSION_NOT_FOUND'}, 'Volatile completion retains no result inventory')
  }
})

test('explicit delivery unloads idle work, preserves native uses and wakes timers after host restart', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-delivery-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const store = await SQLiteStore.open(join(directory, 'state.db'), options)
  t.after(() => store.close())
  let time = 1000, entries = 0, effects = 0
  let paused = Promise.withResolvers<void>()
  const waits = new Set<Readonly<{deadline: number; wake(): void}>>()
  const clock = {now: () => time, wait: (ms: number, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
    if (!ms) return turn(undefined, {signal})
    return new Promise((resolve, reject) => {
      const finish = () => {waits.delete(wait); signal.removeEventListener('abort', abort)}
      const abort = () => {finish(); reject(signal.reason)}
      const wait = {deadline: time + ms, wake: () => {finish(); resolve()}}
      waits.add(wait)
      signal.addEventListener('abort', abort, {once: true})
      if (ms === 50) paused.resolve()
    })
  }}
  const tick = async () => {
    paused = Promise.withResolvers<void>()
    time += 50
    for (const wait of [...waits]) if (wait.deadline <= time) wait.wake()
    await paused.promise
  }
  const waiting = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const released = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write: record => {
      if (record.name === 'call.suspended') waiting.get(String(record.attributes.rootId))?.resolve()
      if (record.name === 'session.released') released.get(String(record.attributes.rootId))?.resolve()
    }}})
  const executor: Executor = {release: async () => {}, execute: async ctx => {
    if (!ctx.continuation) {
      entries++
      if (ctx.input === 'native') {
        const input = ctx.io.read()
        waiting.get(ctx.sessionId)?.resolve()
        return {status: 'completed', value: (await input).value!}
      }
      return {continuation: {position: 'waiting', state: 2}, wait: ctx.input === 'timer'
        ? {operation: 'timer.delay', ms: 500} : {operation: 'io.read'}}
    }
    effects++
    return {status: 'completed', value: Number(ctx.continuation.state)
      + (ctx.resumption?.operation === 'io.read' ? Number(ctx.resumption.message.value) : 40)}
  }}
  const history = new History('delivery', store, options)
  const configuration = {id: 'delivery', identify: randomUUID, clock, log, history,
    limits: {receipts: 64, sessions: 1, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
    bindings: [{id: 'entry', body: null, executor}]}
  const runtime = assembleControl(configuration)
  const start = async (id: string) => {
    const ready = Promise.withResolvers<void>()
    waiting.set(id, ready)
    const session = (await runtime.start('entry', id, {id, persist: true, permissions: ['entry'], deadline: 5000})).attachment!
    await ready.promise
    return session
  }
  const timer = await start('timer')
  const stop = new AbortController()
  t.after(() => stop.abort())
  const running = runtime.run({intervalMs: 50, signal: stop.signal})
  await paused.promise
  await assert.rejects(timer.done, /unloaded/)
  assert.equal(runtime.active, 0)
  assert.equal(waits.size, 1, 'Only the host delivery wait remains resident')
  await assert.rejects(runtime.run({intervalMs: 50, signal: stop.signal}), /already running/)
  const input = await start('input')
  await tick()
  await assert.rejects(input.done, /unloaded/)
  assert.equal(runtime.active, 0, 'Retained sessions do not consume the single execution slot')
  const inputDone = Promise.withResolvers<void>()
  released.set(input.view.id, inputDone)
  await runtime.send(input.view.id, 40, 'input-1')
  await inputDone.promise
  assert.equal(effects, 1)

  const native = await start('native')
  await tick()
  assert.equal(runtime.active, 1, 'An opaque native wait pins its original execution')
  stop.abort()
  await running
  await native.send(42, 'input-2')
  assert.equal((await native.done).thread.call.outcome?.value, 42, 'Stopping delivery does not cancel admitted work')
  await runtime.close()
  assert.equal(waits.size, 0)

  // No wake notification survives this host restart. The new engine discovers
  // the original due Call from storage and executes its continuation once.
  time = 2000
  paused = Promise.withResolvers<void>()
  const successor = assembleControl(configuration)
  const timerDone = Promise.withResolvers<void>()
  released.set(timer.view.id, timerDone)
  // Withhold the checkpoint reply while withdrawing this service. A later
  // service must still be able to claim the same due generation.
  const reading = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
  const checkpoint = store.checkpoint.bind(store)
  const held = t.mock.method(store, 'checkpoint', async (...args: Parameters<typeof checkpoint>) => {
    const saved = await checkpoint(...args)
    reading.resolve()
    await reply.promise
    return saved
  })
  const withdraw = new AbortController()
  const interrupted = successor.run({intervalMs: 50, signal: withdraw.signal})
  try {
    await reading.promise
    withdraw.abort()
    assert.equal(await Promise.race([interrupted.then(() => true), turn(false)]), true)
  } finally {reply.resolve(); held.mock.restore(); await interrupted}
  assert.equal((await successor.read(timer.view.id)).generation, timer.view.generation)
  const resumed = successor.run({intervalMs: 50, signal: new AbortController().signal})
  await Promise.all([timerDone.promise, paused.promise])
  const completed = await successor.read(timer.view.id)
  assert.deepEqual(completed.call.outcome, {status: 'completed', value: 42})
  assert.equal(completed.generation, timer.view.generation + 1)
  assert.equal(entries, 3)
  assert.equal(effects, 2)
  await successor.close()
  await resumed
  assert.equal(waits.size, 0, 'Control shutdown joins the delivery loop before the host closes storage')
})

test('shutdown joins a timer activation whose claim was accepted before its reply arrived', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-delivery-close-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const store = await SQLiteStore.open(join(directory, 'state.db'), options)
  t.after(() => store.close())
  let time = 1000, entries = 0
  const waiting = Promise.withResolvers<void>()
  const clock = {now: () => time, wait: (ms: number, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
    if (!ms) return turn(undefined, {signal})
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}))
  }}
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write: record => {if (record.name === 'call.suspended') waiting.resolve()}}})
  const history = new History('closing', store, options)
  const configuration = {id: 'closing', identify: randomUUID, clock, log, history,
    limits: {receipts: 64, sessions: 2, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
    bindings: [{id: 'entry', body: null, executor: {release: async () => {}, execute: async () => {
      entries++
      return {continuation: {position: 'waiting', state: null}, wait: {operation: 'timer.delay' as const, ms: 500}}
    }}}]}
  const original = assembleControl(configuration)
  const session = (await original.start('entry', null, {id: 'timer', persist: true, permissions: ['entry'], deadline: 3000})).attachment!
  await waiting.promise
  await original.suspend(session.view.id)
  await original.close()
  time = 4000
  const claiming = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
  const admitted = Promise.withResolvers<void>(), admitReply = Promise.withResolvers<void>()
  const commit = store.commit.bind(store)
  store.commit = async proposal => {
    const receipt = await commit(proposal)
    if (proposal.claim) {
      const [accepted, release] = proposal.journal.id === session.view.id ? [claiming, reply] : [admitted, admitReply]
      accepted.resolve()
      await release.promise
    }
    return receipt
  }
  const runtime = assembleControl(configuration)
  const serving = runtime.run({intervalMs: 50, signal: new AbortController().signal})
  await claiming.promise
  const opening = runtime.start('entry', null, {id: 'peer', persist: true, permissions: ['entry'], deadline: 5000})
  await admitted.promise
  const closing = runtime.close()
  admitReply.resolve()
  try {
    const peer = (await opening).attachment!
    await assert.rejects(peer.done, /unloaded/)
  } finally {reply.resolve()}
  const [reports] = await Promise.all([closing, serving])
  assert.deepEqual(reports.map(view => view.id).sort(), ['peer', session.view.id].sort())
  assert.equal(runtime.active, 0, 'Shutdown joins the accepted activation, even when its execution deadline has expired')
  const successor = assembleControl(configuration)
  assert.equal((await (await successor.resume(session.view.id)).done).thread.call.outcome?.status, 'deadline')
  assert.equal(entries, 1, 'Neither shutdown nor deadline recovery repeats the routine')
  await successor.close()
})

test('a restored background reader consumes its invoking routine’s borrowed input', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-borrowed-input-'))
  const store = await SQLiteStore.open(join(directory, 'state.db'), {...options, entries: 64, pending: 8})
  const history = new History('ports', store, store.limits)
  const reading = Promise.withResolvers<void>()
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
    sink: {write(record) {if (record.name === 'operation.started' && record.attributes.operation === 'input.wait') reading.resolve()}}})
  const executor: Executor = {async release() {}, async execute(ctx) {
    const continuation = {position: 'join', state: null}
    if (ctx.resumption?.operation === 'call' || ctx.resumption?.operation === 'call.wait') return ctx.resumption.outcome
    if (ctx.resumption?.operation === 'call.start') return {continuation, wait: {operation: 'call.wait', calls: [{id: ctx.resumption.id}]}}
    if (ctx.input === 'child') return {continuation, wait: {operation: 'call.start', binding: 'receive', input: {}}}
    return {continuation, wait: {operation: 'call', binding: 'child', input: 'child', io: {input: 'parent'}}}
  }}
  const configuration = {id: 'ports', identify: randomUUID, history, log,
    clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
    limits: {receipts: 4, sessions: 1, calls: 3, dispatches: 1, cleanupMs: 1000, valueBytes: 8192, io: {messages: 1, bytes: 1024}},
    bindings: [{id: 'entry', body: null, imports: {child: 'reader'}, executor},
      {id: 'reader', body: null, imports: {receive: 'io_read'}, executor}]}
  const first = assembleControl(configuration)
  t.after(async () => {await first.close(); await store.close(); await rm(directory, {recursive: true, force: true})})
  const {sessionId: id} = await first.start('entry', null, {id: 'chat', scope: 'owner', persist: true, permissions: ['entry', 'reader', 'io_read'], deadline: Date.now() + 8000})
  await reading.promise
  await first.suspend(id)
  await first.close()
  const [graph] = (await Session.inspect(id, history, configuration.limits, t.signal)).pendingLinkages
  assert.equal(graph!.bindings.get('io_read')!.proposalsOnly, undefined, 'Intrinsic input waits keep their original stored identity')
  const missingReader = assembleControl({...configuration, bindings: [configuration.bindings[0]!]})
  try {
    const before = await missingReader.read(id)
    await assert.rejects(missingReader.send(id, 'April only', 'clarification'),
      {name: 'RetainedBindingUnavailable', message: /reader.*missing/})
    assert.deepEqual(await missingReader.read(id), before)
  } finally {await missingReader.close()}
  const second = assembleControl(configuration)
  try {
    const observed = await second.catalog.read('owner', id, t.signal)
    assert.equal(observed.call.suspension?.wait.operation, 'call')
    assert.equal(observed.status, 'waiting-for-input')
    assert.deepEqual((await history.sessions({scope: 'owner', status: observed.status}, 1, t.signal)).items.map(item => item.id), [id])
    const session = await second.resume(id)
    await session.send('April only', 'clarification')
    const done = await session.done
    assert.deepEqual(done.thread.call.outcome, {status: 'completed', value: {done: false, value: 'April only'}})
    assert.equal(done.thread.call.inputQueue.messages, 0)
    assert.equal(done.callBudget.used, 0, 'Receiving consumed no new Call for this input')
  } finally {await second.close()}
})

test('durable suspension releases residency and resumes input and indexed timers through the original calls', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-activation-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'state.db')
  const store = await SQLiteStore.open(path, options)
  t.after(() => store.close())
  let time = 1000, liveWaits = 0, entries = 0, effects = 0, releases = 0
  const clock = {now: () => time, wait: (ms: number, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
    if (ms === 0) return turn(undefined, {signal})
    liveWaits++
    return new Promise((_, reject) => signal.addEventListener('abort', () => {liveWaits--; reject(signal.reason)}, {once: true}))
  }}
  const waiting = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const released = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const suspensions = new Map<string, number>()
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write: record => {
      if (record.name === 'call.suspended' && ['io.read', 'timer.delay'].includes(String(record.attributes.operation))) {
        const id = String(record.attributes.rootId), count = (suspensions.get(id) ?? 0) + 1
        suspensions.set(id, count)
        if (count === (id.endsWith('/timer') ? 2 : 1)) waiting.get(id)?.resolve()
      }
      if (record.name === 'session.released') released.get(String(record.attributes.rootId))?.resolve()
    }}})
  const executor: Executor = {release: async () => {releases++}, execute: async ctx => {
    if (!ctx.continuation) {
      entries++
      if (ctx.input === 'child') return {continuation: {position: 'timer', state: 40}, wait: {operation: 'timer.delay', ms: 500}}
      if (ctx.input === 'timer') return {continuation: {position: 'join', state: 2}, wait: {operation: 'call.start', binding: 'entry', input: 'child'}}
      return {continuation: {position: 'input', state: 2}, wait: {operation: 'io.read'}}
    }
    if (ctx.resumption?.operation === 'call.start') return {continuation: {position: 'join', state: ctx.resumption.id},
      wait: {operation: 'timer.delay', ms: 500}}
    if (ctx.input === 'timer' && ctx.resumption?.operation === 'timer.delay') return {continuation: {position: 'sum', state: 2},
      wait: {operation: 'call.wait', calls: [{id: String(ctx.continuation.state)}]}}
    if (ctx.resumption?.operation === 'call.wait') return {status: 'completed', value: Number(ctx.resumption.outcome.value) + Number(ctx.continuation.state)}
    effects++
    return {status: 'completed', value: ctx.resumption?.operation === 'io.read'
      ? Number(ctx.resumption.message.value) + Number(ctx.continuation.state) : ctx.continuation.state}
  }}
  const configuration = {id: 'activation', identify: randomUUID, clock, log, limits: {receipts: 64, sessions: 2, calls: 3, dispatches: 4, cleanupMs: 100,
    valueBytes: 8192, io: {messages: 2, bytes: 8192}}, bindings: [{id: 'entry', body: null, imports: {entry: 'entry'}, executor}]}
  const runtime = assembleControl({...configuration, history: new History('activation', store, options)})
  const start = async (id: string, input: string) => {
    const ready = Promise.withResolvers<void>()
    waiting.set(id, ready)
    const session = (await runtime.start('entry', input, {id, persist: true, permissions: ['entry'], deadline: 5000})).attachment!
    await ready.promise
    return session
  }
  const input = await start('input', 'input')
  const timer = await start('timer', 'timer')
  const inputDone = assert.rejects(input.done, /unloaded/), timerDone = assert.rejects(timer.done, /unloaded/)
  await runtime.suspend(input.view.id)
  await runtime.suspend(timer.view.id)
  await Promise.all([inputDone, timerDone])
  assert.equal(runtime.active, 0)
  assert.equal(liveWaits, 0, 'Unloading leaves neither input/deadline nor timer waits resident')
  assert.equal(effects, 0)
  assert.equal(releases, 0, 'A yielded body has already released its native use')
  assert.equal(input.view.thread.call.outcome, null)
  assert.deepEqual((await runtime.pending(null, 1)).entries, [])
  await assert.rejects(input.send('old attachment', 'input-3'), /unloaded/)
  const inputReleased = Promise.withResolvers<void>()
  released.set(input.view.id, inputReleased)
  await runtime.send(input.view.id, 40, 'input-4')
  await inputReleased.promise
  assert.equal(effects, 1)
  time = 2000
  const due = await runtime.pending(null, 1)
  assert.deepEqual(due.entries.map(entry => entry.session), [timer.view.id])
  assert.deepEqual(await runtime.pending(null, 1), due, 'A repeated notification/query does not consume the intent')
  assert.deepEqual((await runtime.pending(due.next, 1)).entries, [])
  const reader = await SQLiteStore.open(path, {...options, readOnly: true})
  const retained = new History('activation', reader, options)
  assert.deepEqual(await retained.pending(time, null, 1), due)
  await assert.rejects(new History('foreign', reader, options).pending(time, due.next, 1), /scope/)
  await reader.close()
  const database = new DatabaseSync(path, {readOnly: true})
  const plan = database.prepare(`EXPLAIN QUERY PLAN SELECT journal FROM sessions WHERE runtime = ? AND kind = 'session'
    AND custody IS NULL AND wake_at IS NOT NULL AND (wake_at, journal) > (?, ?) AND wake_at <= ? ORDER BY wake_at, journal LIMIT ?`)
    .all('activation', -1, '', time, 1)
  assert.ok(plan.some(row => String(row.detail).includes('sessions_pending')))
  database.close()
  const successor = assembleControl({...configuration, history: new History('activation', store, options)})
  const resumed = await successor.resume(timer.view.id)
  const result = await resumed.done
  assert.deepEqual(result.thread.call.outcome, {status: 'completed', value: 42})
  assert.equal(result.callBudget.used, 2)
  assert.equal(result.generation, timer.view.generation + 1)
  assert.equal(entries, 3, 'Activation does not replay either entry point')
  assert.equal(effects, 2)
  assert.deepEqual((await successor.pending(null, 1)).entries, [])
  await successor.close()
  // Host shutdown preserves a safe durable wait instead of cancelling it.
  const closing = await start('closing', 'input')
  const detached = assert.rejects(closing.done, /unloaded/)
  const stopped = await runtime.close()
  await detached
  assert.equal(stopped[0]?.thread.call.outcome, null)
  assert.equal(runtime.active, 0)
  assert.equal(liveWaits, 0)
})

test('input racing unload is accepted once and failed suspension never discards the resident owner', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-unload-race-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const mode of ['input-before', 'input-after', 'lost reply', 'refused', 'native']) {
    const store = await SQLiteStore.open(join(directory, `${mode}.db`), options)
    t.after(() => store.close())
    const saving = Promise.withResolvers<void>(), saved = Promise.withResolvers<void>()
    const admitting = Promise.withResolvers<void>(), admit = Promise.withResolvers<void>()
    t.after(() => {admit.resolve(); saved.resolve()})
    const waiting = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>()
    let fault = true, entries = 0, effects = 0
    const intercepted: Store = {
      events: store.events.bind(store), admissionReceipt: store.admissionReceipt.bind(store), stateVersion: store.stateVersion.bind(store), release: store.release.bind(store),
      limits: store.limits, receipt: store.receipt.bind(store), checkpoint: store.checkpoint.bind(store), pending: store.pending.bind(store), sessions: store.sessions.bind(store), owned: store.owned.bind(store),
      content: store.content.bind(store), snapshot: store.snapshot.bind(store),
      commit: async proposal => {
        if (mode === 'input-before' && proposal.expected !== 0 && proposal.input) {
          admitting.resolve()
          await admit.promise
        }
        if (!fault || !proposal.frames.some(frame => frame.entity === 'session' && frame.status === 'suspended')) return store.commit(proposal)
        fault = false
        saving.resolve()
        await saved.promise
        if (mode === 'refused') throw new CommitRefused('Suspension was not saved')
        const receipt = await store.commit(proposal)
        if (mode === 'lost reply') throw new Error('Suspension acknowledgement lost')
        return receipt
      },
    }
    const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
      sink: {write: record => {
        if (record.name === 'call.suspended') waiting.resolve()
        if (record.name === 'call.outcome' && record.attributes.outcome === 'completed') finished.resolve()
      }}})
    const executor: Executor = {release: async () => {}, execute: async ctx => {
      if (!ctx.continuation) {
        entries++
        if (mode === 'native') {
          const input = ctx.io.read()
          waiting.resolve()
          const message = await input
          effects++
          return {status: 'completed', value: message.value!}
        }
        return {continuation: {position: 'input', state: 2}, wait: {operation: 'io.read'}}
      }
      effects++
      assert.equal(ctx.resumption?.operation, 'io.read')
      return {status: 'completed', value: ctx.resumption?.operation === 'io.read' ? Number(ctx.resumption.message.value) + 2 : null}
    }}
    const runtime = assembleControl({id: 'race', identify: randomUUID, log, clock: {now: Date.now, wait: (ms, signal) => delay(ms, undefined, {signal})},
      limits: {receipts: 64, sessions: 1, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
      history: new History('race', intercepted, options), bindings: [{id: 'entry', body: null, executor}]})
    const original = (await runtime.start('entry', null, {id: 'original', persist: true, permissions: ['entry'], deadline: Date.now() + 10000})).attachment!
    await waiting.promise
    if (mode === 'native') {
      await assert.rejects(runtime.suspend(original.view.id), /native/)
      assert.equal(runtime.active, 1)
      await original.send(42, 'input-5')
      assert.equal((await original.done).thread.call.outcome?.value, 42)
    } else {
      const before = mode === 'input-before' ? runtime.send(original.view.id, 40, 'input-6') : null
      // Receipt lookup is asynchronous. Pin this race at input acceptance,
      // rather than assuming JavaScript invocation order is commit order.
      if (before) await admitting.promise
      const unloading = runtime.suspend(original.view.id)
      admit.resolve()
      await saving.promise
      assert.equal(runtime.active, 1, 'Unacknowledged suspension cannot release capacity')
      const after = mode === 'input-after' ? runtime.send(original.view.id, 40, 'input-7') : null
      saved.resolve()
      if (mode === 'refused') {
        await assert.rejects(unloading, /not saved/)
        assert.equal(runtime.active, 1)
        await original.send(40, 'input-8')
        assert.equal((await original.done).thread.call.outcome?.value, 42)
      } else {
        await unloading
        await assert.rejects(original.done, /unloaded/)
        if (before) {
          await before
          const pending = await runtime.pending(null, 1)
          assert.equal(pending.entries[0]?.session, original.view.id, 'Accepted input remains discoverable after its RAM notification is lost')
          const resumed = await runtime.resume(original.view.id)
          assert.equal((await resumed.done).thread.call.outcome?.value, 42)
        } else {
          await (after ?? runtime.send(original.view.id, 40, 'input-9'))
          await finished.promise
        }
      }
    }
    assert.equal(entries, 1)
    assert.equal(effects, 1)
    await runtime.close()
    assert.equal(runtime.active, 0)
  }
})

test('simultaneous activations cannot share a winning claim receipt even when its reply is lost', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-claim-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const store = await SQLiteStore.open(join(directory, 'state.db'), options)
  t.after(() => store.close())
  let reads = 0, lose = true, effects = 0
  const captured = Promise.withResolvers<void>(), waiting = Promise.withResolvers<void>()
  const competing: Store = {
    events: store.events.bind(store), admissionReceipt: store.admissionReceipt.bind(store), stateVersion: store.stateVersion.bind(store), release: store.release.bind(store),
    limits: store.limits, receipt: store.receipt.bind(store), pending: store.pending.bind(store), sessions: store.sessions.bind(store), owned: store.owned.bind(store), content: store.content.bind(store),
    snapshot: store.snapshot.bind(store),
    checkpoint: async (scope, limit) => {
      const snapshot = await store.checkpoint(scope, limit)
      if (++reads === 2) captured.resolve()
      await captured.promise
      return snapshot
    },
    commit: async proposal => {
      const receipt = await store.commit(proposal)
      if (proposal.claim && proposal.expected !== 0 && lose) {lose = false; throw new Error('Claim reply lost')}
      return receipt
    },
  }
  const configuration = {id: 'claims', identify: randomUUID,
    clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
    limits: {receipts: 64, sessions: 1, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
    bindings: [{id: 'entry', body: null, executor: {release: async () => {}, execute: async (ctx: InvocationContext) => {
      if (!ctx.continuation) return {continuation: {position: 'input', state: null}, wait: {operation: 'io.read' as const}}
      effects++
      return {status: 'completed' as const, value: 42}
    }}}]}
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write: record => {if (record.name === 'call.suspended') waiting.resolve()}}})
  const original = assembleControl({...configuration, log, history: new History('claims', store, options)})
  const initial = (await original.start('entry', null, {id: 'original', persist: true, permissions: ['entry'], deadline: Date.now() + 5000})).attachment!
  const oldPosition = initial.observePorts(false).position
  await waiting.promise
  await original.suspend(initial.view.id)
  const observation = {revision: initial.view.revision, generation: initial.view.generation}
  const contenders = [0, 1].map(() => assembleControl({...configuration, history: new History('claims', competing, options)}))
  const results = await Promise.allSettled(contenders.map(control => control.resume(initial.view.id, observation)))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter(result => result.status === 'rejected').length, 1)
  const winner = results.find(result => result.status === 'fulfilled')!
  assert.equal(winner.status, 'fulfilled')
  if (winner.status !== 'fulfilled') throw new Error('No activation was admitted')
  await assert.rejects(winner.value.observePorts(false).read(t.signal, oldPosition), /Invalid session port position/)
  const loser = contenders[results.findIndex(result => result.status === 'rejected')]!
  await assert.rejects(loser.resume(initial.view.id, observation), CommitRefused, 'A delayed wake cannot steal the successor')
  await assert.rejects(loser.resume(initial.view.id, winner.value.view), CommitRefused, 'Even a current observation cannot wake an owned activation')
  await assert.rejects(loser.send(initial.view.id, 'wrong owner', 'input-10'), CommitRefused, 'Input delivery cannot implicitly take over another live owner')
  await winner.value.send('accepted', 'input-11')
  const completed = await winner.value.done
  assert.equal(completed.generation, initial.view.generation + 1)
  assert.equal(completed.thread.call.outcome?.value, 42)
  assert.equal(effects, 1)
  await Promise.all([original, ...contenders].map(control => control.close()))
})

test('new calls use the current host schema while earlier calls retain their inputs and results across restarts', {timeout: 10000}, async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const capacity = {...options, valueBytes: 262144}
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-contracts-'))
  await using resources = new AsyncDisposableStack()
  const store = resources.adopt(await SQLiteStore.open(join(directory.path, 'state.db'), capacity), db => db.close())
  const history = new History('contracts', store, capacity)
  const results: Value[] = []
  const prefixes: number[] = []
  const argumentsByCall = new Map<string, Content>()
  const entry = createGenerationExecutor({instructions: 'Echo', stream: false, interactive: true})
  const model: Executor = {execute: async ctx => {
    argumentsByCall.set(ctx.id, new Content(ctx.input, capacity.valueBytes))
    const {turns, tools, portable} = ctx.input as GenerationInput
    const result = turns.at(-1)?.results[0]?.outcome
    if (result) results.push(result.value)
    else prefixes.push(portable ?? 0)
    const type = tools[0]!.input.type
    const input = type === 'integer' ? 42 : type === 'boolean' ? true : 'next'
    const calls = result ? [] : [{id: randomUUID(), binding: 'echo', input}]
    return {status: 'completed', value: {content: result ? 'ok' : '', calls, usage: null, state: null}}
  }}
  const echo: Executor = {release: async () => {}, execute: async ctx => ({status: 'completed', value: ctx.input})}
  let id: string | undefined
  for (const type of ['integer', 'string', 'boolean', 'boolean']) {
    const tool = {id: 'echo', execution: 'fixture', body: null, input: {type}, output: {type}, executor: echo}
    const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, history, clock: new SystemClock(),
      limits: {receipts: 8, sessions: 1, calls: 16, dispatches: 4, cleanupMs: 100, valueBytes: 32768, io: {messages: 4, bytes: 8192}},
      bindings: [{id: 'agent', body: {tools: ['echo']}, executor: entry, imports: {echo: 'echo', __model__: 'model'}},
        {id: 'model', body: null, ...generation, executor: model},
        ...(!id || type === 'string' ? [tool] : [])],
      loading: {async open() {return {bindings: [tool]}}}})
    try {
      const expected = results.length + 1
      if (id) {
        const session = await runtime.resume(id)
        for (const [call, input] of argumentsByCall) assert.deepEqual(session.readCall(call).input, input)
        await session.send('next', randomUUID())
      } else id = (await runtime.start('agent', null, {id: 'run', persist: true, permissions: ['agent', 'echo', 'model'], deadline: Date.now() + 10000})).sessionId
      await t.waitFor(async () => {
        assert.equal(results.length, expected)
        assert.equal((await runtime.read(id!)).status, 'waiting-for-input')
      })
      await runtime.suspend(id)
    } finally {await runtime.close()}
  }
  assert.deepEqual(results, [42, 'next', true, true])
  assert.deepEqual(prefixes, [0, 2, 4, 4], 'Only a change of contract invalidates the signed prefix')
})

test('background compaction survives restart and session fork cleanly across exact-fork handoff', {timeout: 15000}, async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {compactionConfig} = await import('./config.ts')
  const {branchPosition} = await import('./models/turn-refs.ts')
  const {interrupted} = await import('../utils/promise.ts')
  const capacity = {...options, entries: 128, valueBytes: 262144}
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-bg-compact-recovery-'))
  await using resources = new AsyncDisposableStack()
  const store = resources.adopt(await SQLiteStore.open(join(directory.path, 'state.db'), capacity), db => db.close())
  const history = new History('bg-compact-recovery', store, capacity)

  // Verify branchPosition rewrites every Call ID in background compaction & fragment cursors.
  const moved = branchPosition({
    position: 'idle',
    state: {
      turns: [{id: 'src/call/2', response: {content: 'ok', calls: [], state: null, usage: null}, results: [], notifications: []}],
      notifications: [],
      background: {call: 'src/call/3', through: 'src/call/2', cursor: {count: 1, fragment: {offset: 4, limit: 8,
        previous: {source: 'src/call/4', handoff: {goal: 'g', decisions: [], open: [], rejected: [], next: 'n'}}}}},
    },
  }, id => id.replace(/^src\//, 'dst/'), false) as {state: {background: {call: string; through: string; cursor: {fragment: {previous: {source: string}}}}}}
  assert.equal(moved.state.background.call, 'dst/call/3')
  assert.equal(moved.state.background.through, 'dst/call/2')
  assert.equal(moved.state.background.cursor.fragment.previous.source, 'dst/call/4')

  // Durable crash/detach during in-flight background compaction: first host detaches while bg is running,
  // second host restores the session cleanly (marking the lost native compaction unknown without failing the agent)
  // and continues working on the next user message!
  const bgStarted = Promise.withResolvers<void>()
  const releaseBg = Promise.withResolvers<void>()
  let modelTurns = 0
  const entry = createGenerationExecutor({instructions: 'Chat', stream: false, interactive: true})
  const makeRuntime = (compactMode: 'block' | 'complete') => assembleControl({
    id: history.runtimeId, identify: randomUUID, history, clock: new SystemClock(),
    limits: {
      receipts: 16, sessions: 2, calls: 16, dispatches: 8, cleanupMs: 500, valueBytes: 32768, io: {messages: 4, bytes: 8192},
      compaction: compactionConfig({enabled: true, background: true, pruneFraction: 0.65, compactFraction: 0.8, tailFraction: 0.25, maxTokens: 10_000}),
    },
    bindings: [
      {id: 'chat', body: {tools: []}, executor: entry, imports: {__model__: 'model'}},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        const input = ctx.input as GenerationInput
        const base = {calls: [], state: null, inputCapacity: 10_000}
        if (input.instructions.includes('Merge the supplied completed exchanges')) {
          if (compactMode === 'block') {
            bgStarted.resolve()
            await interrupted(releaseBg.promise, ctx.signal)
          }
          return {status: 'completed', value: {...base, usage: {inputTokens: 400, totalTokens: 450},
            content: {goal: 'recovered', decisions: [], open: [], rejected: [], next: 'continue'}}}
        }
        modelTurns++
        return {status: 'completed', value: {...base, content: 'ok-' + modelTurns + '-e' + (input.epoch?.epoch ?? 0),
          usage: {inputTokens: modelTurns === 1 ? 8600 : 8700, totalTokens: 8900}}}
      }}},
    ],
  })

  const first = makeRuntime('block')
  const started = await first.start('chat', 'hi', {id: 'bg-rec', persist: true, permissions: ['chat', 'model'], deadline: Date.now() + 60_000})
  assert.deepEqual(await started.attachment!.read(t.signal), {done: false, value: 'ok-1-e0'})
  await bgStarted.promise
  await first.close()

  const second = makeRuntime('complete')
  t.after(() => second.close())
  const resumed = await second.resume(started.sessionId)
  // Lost in-flight background compaction resolved cleanly without crashing the interactive session!
  await t.waitFor(async () => assert.equal((await second.read(started.sessionId)).status, 'waiting-for-input'))
  await resumed.send('next', randomUUID())
  assert.deepEqual(await resumed.read(t.signal), {done: false, value: 'ok-2-e0'})
  // Turn 2's fresh background compaction finishes cleanly during idle on the restored host!
  await t.waitFor(async () => {
    const view = resumed.readCall(started.sessionId + '/call/1')
    assert.equal((view.suspension?.continuation.state as {epoch?: {epoch: number}} | undefined)?.epoch?.epoch, 1)
  })
  await resumed.send('final', randomUUID())
  assert.deepEqual(await resumed.read(t.signal), {done: false, value: 'ok-3-e1'})
  await resumed.endInput()
  await resumed.done
})

test('recovery pins admitted contracts, bodies and import identities before acquiring execution ownership', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-contract-recovery-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const options = {entries: 13, valueBytes: 65536, pending: 16, timeoutMs: sqliteWriterTimeoutMs}
  const path = join(directory, 'state.db')
  let store = await SQLiteStore.open(path, {...options, entries: 64})
  t.after(async () => {await store.close()})
  let waiting = Promise.withResolvers<void>()
  let entries = 0, effects = 0
  // The checkpoint can reconstruct these bytes even if the helper's original
  // bundle leaf disappears. Only a direct journal read proves that leaf exists.
  const continuation = {position: 'input', state: {increment: 2, text: 'x'.repeat(3072)}}
  const executor: Executor = {release: async () => {}, execute: async ctx => {
    if (!ctx.continuation) {
      entries++
      return {continuation: {position: 'admitted', state: null}, wait: {operation: 'io.read'}}
    }
    if (ctx.continuation.position === 'admitted') return {continuation, wait: {operation: 'io.read'}}
    if (ctx.resumption?.operation === 'call') return ctx.resumption.outcome
    assert.deepEqual(ctx.operation.list().map(tool => tool.id), ['calculate'])
    assert.throws(() => ctx.operation.list(['retired']), /retired.*unavailable/)
    const [operation] = ctx.operation.list(['calculate'])
    assert.equal(operation?.description, retainedHelper.description)
    assert.deepEqual(operation?.input, retainedHelper.input)
    return {continuation: {position: 'child', state: null}, wait: {operation: 'call', binding: 'calculate', input: ctx.input,
      access: {permissions: ['calculate']}}}
  }}
  const binding = {id: 'entry', body: null, imports: {calculate: 'helper', retired: 'retired'}, input: {type: 'integer'}, output: {type: 'integer'}, executor}
  const amount = (description: string, mode = 'automatic') => ({anyOf: [{type: 'integer', description}, {const: {description: mode}}]})
  const helper = {id: 'helper', body: {increment: 2}, description: 'Add two', input: amount('Amount'), output: {type: 'integer'}, executor: {
    release: async () => {}, execute: async ctx => {
      effects++
      return {status: 'completed', value: Number(ctx.input) + (ctx.body.value as {increment: number}).increment}
    },
  } satisfies Executor}
  const unrelated = {...helper, id: 'unrelated'}
  const configuration = {id: 'contracts', identify: randomUUID, bindings: [binding, helper, unrelated],
    // Reopening and checking the captured bindings consumes no simulated session time.
    clock: {now: () => 1000, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
    limits: {receipts: 8, sessions: 1, calls: 2, dispatches: 1, cleanupMs: 100, valueBytes: 8192, io: {messages: 1, bytes: 8192}}}
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write: record => {if (record.name === 'call.suspended') waiting.resolve()}}})
  const retired = {id: 'retired', body: null, executor: {...helper.executor, stateScope: 'retired'}}
  const original = assembleControl({...configuration, bindings: [...configuration.bindings, retired], log, history: new History('contracts', store, store.limits)})
  const admitted = await original.start('entry', 40, {id: 'original', persist: true, permissions: ['entry', 'helper', 'unrelated', 'retired'], deadline: configuration.clock.now() + 5000})
  await waiting.promise
  await original.suspend(admitted.sessionId)
  // Take the paged checkpoint in a new activation.
  waiting = Promise.withResolvers<void>()
  const writer = await original.resume(admitted.sessionId)
  await writer.send('checkpoint', 'checkpoint')
  await waiting.promise
  await original.suspend(admitted.sessionId)
  await original.close()
  await store.close()
  store = await SQLiteStore.open(path, options)
  const history = new History('contracts', store, options)
  const before = await history.checkpoint({kind: 'session', id: admitted.sessionId}, options.entries)
  const callFrame = before.frames.find(frame => frame.entity === 'call')!
  const primary = decodeCallFrame(callFrame, options.valueBytes)
  assert.equal(typeof primary.suspension?.continuation, 'string', 'The checkpoint retains its continuation ref')
  assert.equal(admitted.attachment!.view.callBudget.used, 1, 'The imported helper has not been called yet')
  const body = new Content(helper.body, options.valueBytes)
  const retained = await history.contentByRef({kind: 'session', id: admitted.sessionId}, [body.ref])
  assert.equal(retained.has(body.ref), true, 'Admission retains binding body before the first dependent call')
  await assert.rejects(history.contentByRef({kind: 'session', id: 'unrelated'}, [body.ref]), /unavailable in this journal/)
  assert.equal((await Session.inspect(admitted.sessionId, history, configuration.limits, t.signal)).pendingLinkages.length, 1)
  for (const bindings of [
    [{...binding, input: {type: 'number'}}, helper, unrelated],
    [{...binding, output: {type: 'number'}}, helper, unrelated],
    [binding, {...helper, body: {increment: 3}}, unrelated],
    [{...binding, imports: {calculate: 'unrelated'}}, helper, unrelated],
  ]) {
    const changed = assembleControl({...configuration, bindings, history})
    await assert.rejects(changed.resume(admitted.sessionId), RetainedBindingUnavailable)
    assert.equal(changed.active, 0)
    await changed.close()
    assert.deepEqual(await history.checkpoint({kind: 'session', id: admitted.sessionId}, options.entries), before)
  }
  const unavailable = assembleControl({...configuration, history, bindings: [binding, {...helper, executor: {
    ...helper.executor, validate: () => {throw new Error('Required environment unavailable')},
  }}, unrelated]})
  try {
    await assert.rejects(unavailable.resume(admitted.sessionId), /invalid execution binding helper: Required environment unavailable/)
    assert.deepEqual(await history.checkpoint({kind: 'session', id: admitted.sessionId}, options.entries), before)
    assert.equal(effects, 0)
  } finally {await unavailable.close()}
  const read = store.content.bind(store)
  store.content = async (...args) => (await read(...args)).filter(content => content.ref !== body.ref)
  const incomplete = assembleControl({...configuration, history})
  try {
    await assert.rejects(incomplete.resume(admitted.sessionId), /Content is unavailable in this journal/)
    assert.deepEqual(await history.checkpoint({kind: 'session', id: admitted.sessionId}, options.entries), before)
    assert.equal(effects, 0)
  } finally {await incomplete.close(); store.content = read}
  const replacement = {...helper, imports: {['x'.repeat(configuration.limits.valueBytes - 64)]: 'entry'}}
  const retainedHelper = {...helper, description: 'Increment by two', input: amount('Starting number', 'manual')}
  let supplied = [replacement, retainedHelper]
  const entry = {...binding, output: {...binding.output, description: 'Total'}}
  const recovered = assembleControl({...configuration, bindings: [entry, replacement, {...unrelated, body: {increment: 100}}], history,
    loading: {open: async sources => {assert.deepEqual(sources.map(r => r.id), ['helper', 'retired']); return {bindings: supplied}}}})
  try {
    await assert.rejects(recovered.resume(admitted.sessionId), /Duplicate binding identity: helper/)
    assert.deepEqual(await history.checkpoint({kind: 'session', id: admitted.sessionId}, options.entries), before)
    supplied = [retainedHelper]
    const session = await recovered.resume(admitted.sessionId)
    await session.send('wake', 'input')
    assert.deepEqual((await session.done).thread.call.outcome, {status: 'completed', value: 42})
    assert.equal(entries, 1)
    assert.equal(effects, 1)
  } finally {await recovered.close()}
})

test('a fresh engine resumes committed execution after SIGKILL without repeating confirmed or uncertain effects',
  async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-recovery-'))
    t.after(() => rm(directory, {recursive: true, force: true}))
    // Each crash and recovery has its own deadline and owns its child processes.
    for (const mode of ['continuation', 'background', 'opaque', 'lookup', 'output', 'child output', 'bound output']) await t.test(mode, {timeout: 20000}, async t => {
      const opaque = mode !== 'continuation' && mode !== 'background'
      const path = join(directory, `${mode}.db`), effects = join(directory, `${mode}.effects`)
      const result = join(directory, `${mode}.result`), queries = join(directory, `${mode}.queries`)
      const launch = async (recover: boolean): Promise<{view: SessionView; output: unknown[]; stop(): Promise<void>}> => {
        const source = `
          import {assembleControl} from ${JSON.stringify(new URL('./runtime.ts', import.meta.url).href)}
          import {History} from ${JSON.stringify(new URL('./history/history.ts', import.meta.url).href)}
          import {SQLiteStore} from ${JSON.stringify(new URL('../adapters/storage/sqlite.ts', import.meta.url).href)}
          import {Logger} from ${JSON.stringify(new URL('../utils/log.ts', import.meta.url).href)}
          import {appendFileSync, readFileSync, writeFileSync} from 'node:fs'
          import {randomUUID} from 'node:crypto'
          import {setImmediate as turn} from 'node:timers/promises'
          const recover = ${recover}, opaque = ${opaque}
          const options = ${JSON.stringify(options)}
          const store = await SQLiteStore.open(${JSON.stringify(path)}, options)
          const clock = {now: () => recover ? 2000 : 1000, wait: (ms, signal) => {
            if (ms === 0) return turn(undefined, {signal})
            signal.throwIfAborted()
            return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}))
          }}
          let session, waits = 0
          const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
            sink: {write: record => {
              if (!recover && record.name === 'call.suspended' && record.attributes.operation === 'timer.delay'
                && ++waits === ${mode === 'background' ? 2 : 1}) process.send({view: session.view})
              if (!recover && record.name === 'operation.started' && record.attributes.operation === 'output.wait'
                && (${mode !== 'bound output'} || session.view.thread.call.outputQueue.messages === 4)) process.send({view: session.view})
            }}})
          const executor = {release: async () => {}, execute: async ctx => {
            if (${mode === 'background'}) {
              if (ctx.input === 41) {
                if (!ctx.continuation) {
                  appendFileSync(${JSON.stringify(effects)}, ctx.id + '\\n')
                  return {continuation: {position: 'result', state: 42}, wait: {operation: 'timer.delay', ms: 500}}
                }
                return {status: 'completed', value: ctx.continuation.state}
              }
              if (!ctx.continuation) return {continuation: {position: 'accepted', state: null},
                wait: {operation: 'call.start', binding: 'entry', input: 41}}
              if (ctx.resumption.operation === 'call.start') return {continuation: {position: 'input', state: ctx.resumption.id}, wait: {operation: 'io.read'}}
              if (ctx.resumption.operation === 'io.read') return {continuation: {position: 'timer', state: {id: ctx.continuation.state, add: ctx.resumption.message.value}},
                wait: {operation: 'timer.delay', ms: 500}}
              if (ctx.resumption.operation === 'timer.delay') return {continuation: {position: 'join', state: ctx.continuation.state.add},
                wait: {operation: 'call.wait', calls: [{id: ctx.continuation.state.id}]}}
              return {status: 'completed', value: ctx.resumption.outcome.value + ctx.continuation.state}
            }
            if (${mode === 'bound output'} && ctx.input === null) {
              if (ctx.continuation) return ctx.resumption.outcome
              return {continuation: {position: 'child', state: null},
                wait: {operation: 'call', binding: 'entry', input: 41, io: {output: 'parent'}}}
            }
            if (${mode === 'child output'} && ctx.input === null) {
              const child = await ctx.call('entry', 41)
              const fragment = await child.read(ctx.signal)
              await ctx.io.write(fragment.value)
              process.send({view: session.view})
              await child.read(ctx.signal)
              throw new Error('The original producer is still waiting for input')
            }
            if (opaque || ctx.input === 41) {
              appendFileSync(${JSON.stringify(effects)}, ctx.id + '\\n')
              if (opaque) {
                writeFileSync(${JSON.stringify(result)}, JSON.stringify({id: ctx.id, input: ctx.input, value: Number(ctx.input) + 42}))
                if (${mode === 'output'}) {
                  for (const text of ['first', 'second', 'third', 'fourth', 'unaccepted']) await ctx.io.write(text)
                  throw new Error('A full output queue must wait for its consumer')
                }
                if (${mode === 'bound output'}) {
                  for (let index = 1; index <= 9; index++) await ctx.io.write(index)
                  throw new Error('Both retained output queues must wait for their consumer')
                }
                if (${mode === 'child output'}) {
                  await ctx.io.write('forwarded')
                  await ctx.io.read()
                  throw new Error('No further input was supplied')
                }
                process.send({view: session.view})
                return new Promise(resolve => ctx.signal.addEventListener('abort', () => resolve({status: 'cancelled', value: null}), {once: true}))
              }
              return {status: 'completed', value: ctx.input + 1}
            }
            if (!ctx.continuation) return {continuation: {position: 'child', state: null}, wait: {operation: 'call', binding: 'entry', input: 41}}
            if (ctx.continuation.position === 'child') return {continuation: {position: 'input', state: ctx.resumption.outcome.value}, wait: {operation: 'io.read'}}
            if (ctx.continuation.position === 'input') return {continuation: {position: 'timer', state: ctx.continuation.state + ctx.resumption.message.value}, wait: {operation: 'timer.delay', ms: 500}}
            return {status: 'completed', value: ctx.continuation.state}
          }}
          if (${mode === 'lookup'}) executor.lookup = async (id, input, signal) => {
            signal.throwIfAborted()
            appendFileSync(${JSON.stringify(queries)}, id + '\\n')
            const receipt = JSON.parse(readFileSync(${JSON.stringify(result)}, 'utf8'))
            if (receipt.id !== id || receipt.input !== input) throw new Error('Original external outcome is unavailable')
            return {status: 'completed', value: receipt.value}
          }
          const runtime = assembleControl({id: 'recovery', identify: randomUUID, clock, log, history: new History('recovery', store, options),
            limits: {receipts: 64, sessions: 1, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 4, bytes: 8192}},
            bindings: [{id: 'entry', body: {format: 1}, imports: {entry: 'entry'}, input: {type: ['integer', 'null']}, output: {type: 'integer'}, executor}]})
          session = recover ? await runtime.resume('original') : (await runtime.start('entry', null,
            {id: 'original', persist: true, permissions: ['entry'], deadline: 5000})).attachment
          if (recover) {
            const output = []
            for (;;) {
              const message = await session.read(new AbortController().signal)
              if (message.done) break
              output.push(message.value)
            }
            process.send({view: await session.done, output})
          } else if (!opaque) await session.send(3, 'input-12')
        `
        const child = spawn(process.execPath, ['--input-type=module', '-e', source], {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
        let errors = ''
        child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {errors = (errors + chunk).slice(-8192)})
        const exited = once(child, 'exit')
        const stop = async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited}
        t.after(stop)
        const message = await Promise.race([once(child, 'message'), exited.then(() => {throw new Error(errors || 'Engine exited before its receipt')})])
        const received = message[0] as {view: SessionView; output?: unknown[]}
        return {view: received.view, output: received.output ?? [], stop}
      }
      const initial = await launch(false)
      assert.equal(initial.view.callBudget.used, !opaque ? 0 : ['child output', 'bound output'].includes(mode) ? 2 : 1)
      await initial.stop()
      const recovered = await launch(true)
      assert.equal(recovered.view.id, initial.view.id)
      assert.equal(recovered.view.thread.call.id, initial.view.thread.call.id)
      assert.equal(recovered.view.callBudget.used, initial.view.callBudget.used)
      assert.equal(recovered.view.generation, initial.view.generation + 1)
      assert.deepEqual(recovered.view.thread.call.outcome, opaque ? {status: 'unknown', value: null} : {status: 'completed', value: 45})
      assert.deepEqual(recovered.view.thread.call.evidence, mode === 'lookup' ? {status: 'completed', value: 42} : null)
      assert.deepEqual(recovered.output, mode === 'output' ? ['first', 'second', 'third', 'fourth']
        : mode === 'child output' ? ['forwarded'] : mode === 'bound output' ? [1, 2, 3, 4, 5, 6, 7, 8] : [],
        'Only accepted fragments survive loss; pending publication and partial output do not become success')
      assert.equal((await readFile(effects, 'utf8')).trim().split('\n').length, 1, 'The original effect cannot be replayed')
      await recovered.stop()
      if (mode === 'lookup') {
        const again = await launch(true)
        assert.deepEqual(again.view.thread.call.evidence, {status: 'completed', value: 42})
        assert.equal(again.view.thread.call.release, 'failed', 'Outcome lookup cannot certify old resource release')
        await again.stop()
        assert.equal((await readFile(queries, 'utf8')).trim().split('\n').length, 1, 'Accepted confirmation needs no repeated external query')
        assert.equal((await readFile(effects, 'utf8')).trim().split('\n').length, 1)
      }
    })
  })

test('outcome lookup preserves uncertainty, cancellation bounds and durable evidence acceptance', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-outcome-lookup-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const mode of ['absent', 'expired', 'unknown', 'error', 'malformed', 'invalid result', 'timeout', 'cancel', 'refused commit', 'lost reply']) {
    await t.test(mode, async () => {
      const store = await SQLiteStore.open(join(directory, `${mode}.db`), options)
      try {
        let effects = 0, queries = 0, abortReason = ''
        const started = Promise.withResolvers<void>()
        const events: string[] = []
        const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
          sink: {write: record => {events.push(record.name)}}})
        const executor: Executor = {
          ...(mode === 'lost reply' && {stateScope: 'supplier'}),
          execute: async ctx => {
            await ctx.ownedState?.('receipt', () => ({result: null, replacement: 'original enrollment'}))
            effects++
            throw new Error('Original reply unavailable')
          },
          release: async () => {},
          lookup: async (id, input, signal, original) => {
            assert.equal(id, admitted.attachment!.view.thread.call.id)
            assert.deepEqual(input, {schema: 'integer'})
            if (mode === 'lost reply') assert.equal(await original.readState!('receipt'), 'original enrollment')
            else assert.equal(original.readState, undefined)
            queries++
            started.resolve()
            if (mode === 'absent') return null
            if (mode === 'expired') return receiptUnavailable
            if (mode === 'unknown') return {status: 'unknown', value: null}
            if (mode === 'error') throw new Error('External observation unavailable')
            if (mode === 'malformed') return {status: 'invalid', value: null} as unknown as Outcome
            if (mode === 'invalid result') return {status: 'completed', value: '42'}
            if (mode === 'timeout' || mode === 'cancel') return new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => {abortReason = String(signal.reason); reject(signal.reason)}, {once: true})
            })
            return {status: 'completed', value: effects + 41}
          },
        }
        const configuration = {id: 'lookup', identify: randomUUID, log,
          clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
          limits: {receipts: 8, sessions: 1, calls: 1, dispatches: 1, cleanupMs: 50, valueBytes: 8192, io: {messages: 1, bytes: 8192}},
          bindings: [{id: 'entry', body: null, output: {type: 'integer'}, executor}], history: new History('lookup', store, options)}
        const original = assembleControl(configuration)
        const admitted = await original.start('entry', {schema: 'integer'}, {id: 'original', persist: true, permissions: ['entry'], deadline: Date.now() + 5000})
        assert.equal((await admitted.attachment!.done).thread.call.outcome?.status, 'unknown')
        assert.equal(queries, 0, 'Normal execution does not implicitly query or retry its effect')
        await original.close()
        const commit = store.commit.bind(store)
        let inject = mode === 'refused commit' || mode === 'lost reply'
        store.commit = async proposal => {
          if (mode === 'absent') assert.ok(proposal.frames.every(frame => frame.entity !== 'call'),
            'A confirmed release and an empty lookup leave the Call unchanged')
          if (inject && proposal.frames.some(frame => frame.entity === 'call' && (frame.content.value as {evidence: unknown}).evidence)) {
            inject = false
            if (mode === 'refused commit') throw new CommitRefused('Evidence commit refused')
            await commit(proposal)
            throw new Error('Evidence commit reply lost')
          }
          return commit(proposal)
        }
        const recovered = assembleControl(configuration)
        const lookup = executor.lookup!
        executor.lookup = async () => {throw new Error('Mutated executor must not replace the pinned lookup')}
        const attachment = await recovered.resume(admitted.sessionId)
        if (mode === 'cancel') {
          await started.promise
          await attachment.stop()
        }
        if (mode === 'refused commit') await assert.rejects(attachment.done, /Evidence commit refused/)
        else if (mode === 'invalid result') await assert.rejects(attachment.done, /Invalid call result/)
        else await attachment.done
        const observation = await recovered.read(admitted.sessionId)
        assert.deepEqual(observation.call.outcome, {status: 'unknown', value: null})
        assert.deepEqual(observation.call.evidence, mode === 'lost reply' ? {status: 'completed', value: 42} : mode === 'expired' ? receiptUnavailable : null)
        assert.equal(effects, 1)
        assert.equal(queries, 1)
        if (mode === 'timeout') assert.match(abortReason, /lookup deadline reached/)
        if (mode === 'cancel') assert.match(abortReason, /cancelled/)
        assert.equal(recovered.active, 0)
        assert.ok(events.includes('call.lookup'))
        await recovered.close()
        if (mode === 'expired' || mode === 'absent' || mode === 'unknown') {
          executor.lookup = lookup
          const again = assembleControl(configuration)
          await (await again.resume(admitted.sessionId)).done
          await again.close()
          assert.equal(queries, mode === 'expired' ? 1 : 2)
          assert.equal(effects, 1)
        }
      } finally {await store.close()}
    })
  }
})

test('child continuation refusal and uncertain acceptance preserve their distinct durable outcomes', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-child-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const mode of ['refused', 'lost reply', 'unavailable'] as const) await t.test(mode, async t => {
    const store = await SQLiteStore.open(join(directory, `${mode}.db`), options)
    t.after(() => store.close())
    let fault = true, unavailable = false, entries = 0, effects = 0
    const supplied: Store = {
      events: store.events.bind(store), admissionReceipt: store.admissionReceipt.bind(store), stateVersion: store.stateVersion.bind(store), release: store.release.bind(store),
      limits: store.limits, checkpoint: store.checkpoint.bind(store), pending: store.pending.bind(store), sessions: store.sessions.bind(store), owned: store.owned.bind(store),
      content: store.content.bind(store), snapshot: store.snapshot.bind(store),
      receipt: (...args) => unavailable ? Promise.reject(new Error('Receipt unavailable')) : store.receipt(...args),
      commit: async proposal => {
        if (fault && proposal.frames.some(frame => frame.entity === 'call' && frame.status === 'ready'
          && (frame.content.value as {parent: string | null}).parent !== null)) {
          fault = false
          if (mode === 'refused') throw new CommitRefused('Child admission refused')
          await store.commit(proposal)
          unavailable = mode === 'unavailable'
          throw new Error('Child acknowledgement lost')
        }
        return store.commit(proposal)
      },
    }
    const executor: Executor = {release: async () => {}, execute: async ctx => {
      if (ctx.input === 'child') {effects++; return {status: 'completed', value: 42}}
      if (!ctx.continuation) {
        entries++
        return {continuation: {position: 'result', state: null}, wait: {operation: 'call', binding: 'entry', input: 'child'}}
      }
      assert.ok(ctx.resumption?.operation === 'call')
      return ctx.resumption.outcome
    }}
    const configuration = {id: 'child-admission', identify: randomUUID,
      clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
      limits: {receipts: 8, sessions: 1, calls: 2, dispatches: 2, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
      bindings: [{id: 'entry', body: null, imports: {entry: 'entry'}, executor}]}
    const runtime = assembleControl({...configuration, history: new History(configuration.id, supplied, options)})
    t.after(() => runtime.close())
    const session = (await runtime.start('entry', null,
      {id: 'original', persist: true, permissions: ['entry'], deadline: Date.now() + 10000})).attachment!
    if (mode === 'unavailable') {
      await assert.rejects(session.done, /Child acknowledgement lost/)
      assert.equal(effects, 0, 'Losing acceptance evidence cannot authorize dispatch')
      const successor = assembleControl({...configuration, history: new History(configuration.id, store, options)})
      t.after(() => successor.close())
      const resumed = await successor.resume(session.view.id)
      const done = await resumed.done
      assert.equal(done.thread.call.id, session.view.thread.call.id)
      assert.deepEqual(done.thread.call.outcome, {status: 'completed', value: 42})
      assert.equal(done.callBudget.used, 2)
    } else {
      const done = await session.done
      assert.deepEqual(done.thread.call.outcome, mode === 'refused'
        ? {status: 'failed', value: null} : {status: 'completed', value: 42})
      assert.equal(done.callBudget.used, mode === 'refused' ? 1 : 2)
      const checkpoint = await store.checkpoint({runtime: configuration.id, journal: {kind: 'session', id: done.id}}, options.entries)
      assert.equal(checkpoint.frames.filter(frame => frame.entity === 'call').length, mode === 'refused' ? 1 : 2)
    }
    assert.equal(entries, 1, 'Recovery resumes the accepted continuation instead of replaying its body')
    assert.equal(effects, mode === 'refused' ? 0 : 1)
    assert.equal(runtime.active, 0)
  })
})

test('execution waits for acceptance and reconciles lost replies without skipping physical cleanup', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-acceptance-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const mode of ['admission', 'unknown admission', 'lost reply', 'unknown result']) {
    const store = await SQLiteStore.open(join(directory, `${mode}.db`), options)
    t.after(() => store.close())
    let fault = true, unavailable = false, effects = 0, releases = 0
    const failing: Store = {
      events: store.events.bind(store), stateVersion: store.stateVersion.bind(store), release: store.release.bind(store),
      limits: store.limits, checkpoint: store.checkpoint.bind(store), pending: store.pending.bind(store), sessions: store.sessions.bind(store), owned: store.owned.bind(store), content: store.content.bind(store),
      snapshot: store.snapshot.bind(store),
      receipt: (...args) => {
        if (unavailable) return Promise.reject(new Error('Admission observation unavailable'))
        return store.receipt(...args)
      },
      admissionReceipt: (...args) => {
        if (unavailable) return Promise.reject(new Error('Admission observation unavailable'))
        return store.admissionReceipt(...args)
      },
      commit: async proposal => {
        if (fault && proposal.frames.some(frame => frame.entity === 'call' && frame.status === (mode.includes('admission') ? 'ready' : 'completed'))) {
          fault = false
          if (mode === 'admission') throw new CommitRefused('Admission refused')
          if (mode === 'unknown admission') {
            await store.commit(proposal)
            unavailable = true
          }
          if (mode === 'lost reply') await store.commit(proposal)
          throw new Error('Commit acknowledgement unavailable')
        }
        return store.commit(proposal)
      },
    }
    const configuration = {id: 'acceptance', identify: randomUUID, clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
      limits: {receipts: 64, sessions: 1, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
      bindings: [{id: 'entry', body: null, executor: {
        execute: async () => {effects++; return {status: 'completed' as const, value: 42}}, release: async () => {releases++},
      }}]}
    const runtime = assembleControl({...configuration, history: new History('acceptance', failing, options)})
    const access = {id: 'original', persist: true, permissions: ['entry'], deadline: Date.now() + 10000}
    if (mode === 'admission') {
      await assert.rejects(runtime.start('entry', null, access), /Admission refused/)
      assert.equal(effects, 0)
      assert.equal(runtime.active, 0)
      assert.deepEqual((await ((await runtime.start('entry', null, access)).attachment!).done).thread.call.outcome, {status: 'completed', value: 42})
    } else if (mode === 'unknown admission') {
      await assert.rejects(runtime.start('entry', null, access), /Admission observation unavailable/)
      assert.equal(effects, 0)
      assert.equal(runtime.active, 0)
      unavailable = false
      const accepted = await runtime.start('entry', null, access)
      assert.equal(accepted.receipt.revision, 1)
      assert.equal(accepted.attachment, null, 'A reconciled admission cannot silently claim execution')
      assert.equal(effects, 0)
      const restored = await runtime.resume(accepted.sessionId)
      assert.deepEqual((await restored.done).thread.call.outcome, {status: 'completed', value: 42})
    } else {
      const session = (await runtime.start('entry', null, access)).attachment!
      if (mode === 'lost reply') assert.deepEqual((await session.done).thread.call.outcome, {status: 'completed', value: 42})
      else {
        await assert.rejects(session.done, /Commit acknowledgement unavailable/)
        const successor = assembleControl({...configuration, history: new History('acceptance', store, options)})
        const restored = await successor.resume('original')
        assert.equal((await restored.done).thread.call.outcome?.status, 'unknown')
        await successor.close()
      }
    }
    assert.equal(effects, 1)
    assert.equal(releases, 1, 'A failed persistence acknowledgement still releases this process’s native use')
    assert.equal(runtime.active, 0)
    await runtime.close()
  }
})

test('a stale Control cannot deliver input or dispatch after a successor claims the same session', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const store = await SQLiteStore.open(join(directory, 'state.db'), options)
  t.after(() => store.close())
  const waiting = Promise.withResolvers<void>()
  let entries = 0, effects = 0
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write: record => {if (record.name === 'call.suspended') waiting.resolve()}}})
  const configuration = {id: 'owners', identify: randomUUID, log, clock: {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})},
    limits: {receipts: 64, sessions: 1, calls: 3, dispatches: 4, cleanupMs: 100, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
    bindings: [{id: 'entry', body: null, executor: {release: async () => {}, execute: async (ctx: Parameters<import('./control/executor.ts').Executor['execute']>[0]) => {
      if (!ctx.continuation) {
        entries++
        return {continuation: {position: 'input', state: null}, wait: {operation: 'io.read' as const}}
      }
      effects++
      return {status: 'completed' as const, value: 42}
    }}}]}
  const previous = assembleControl({...configuration, history: new History('owners', store, options)})
  const original = (await previous.start('entry', null, {id: 'original', persist: true, permissions: ['entry'], deadline: Date.now() + 5000})).attachment!
  await waiting.promise
  const successor = assembleControl({...configuration, history: new History('owners', store, options)})
  const restored = await successor.resume(original.view.id)
  assert.equal((await previous.read(original.view.id)).generation, restored.view.generation,
    'A resident stale owner reads the current accepted generation, not its attachment')
  await assert.rejects(original.send('stale', 'input-13'), /conflict|different payload/)
  await restored.send('accepted', 'input-14')
  const completed = (await restored.done).thread.call.outcome
  assert.equal(completed?.value, 42)
  assert.deepEqual(await previous.inspectPrimary(original.view.id, 'status', t.signal),
    {call: original.view.thread.call.id, thread: original.view.thread.id, status: 'completed', current: null, outcome: completed})
  const lost = assert.rejects(original.done, /conflict|different payload/)
  await assert.rejects(original.stop(), /conflict|different payload/)
  await lost
  assert.equal(entries, 1)
  assert.equal(effects, 1)
  await previous.close()
  await successor.close()
})

test('a suspended tree can stop, expire, or be deleted after the agent is removed', {timeout: 10000}, async t => {
  for (const mode of ['stop', 'deadline', 'delete'] as const) {
    await t.test(mode, async () => {
      const directory = await mkdtemp(join(tmpdir(), `berry-suspended-${mode}-`))
      t.after(() => rm(directory, {recursive: true, force: true}))
      const store = await SQLiteStore.open(join(directory, 'state.db'), options)
      t.after(() => store.close())
      let currentTime = 1000
      const suspended = new Set<string>(), ready = Promise.withResolvers<void>()
      const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
        sink: {write: record => {
          if (record.name === 'call.suspended' && typeof record.attributes.targetId === 'string') {
            suspended.add(record.attributes.targetId)
            if (suspended.has('entry') && suspended.has('child_wait')) ready.resolve()
          }
        }}})
      const configuration = {id: 'suspended-' + mode, identify: randomUUID, log,
        clock: {now: () => currentTime, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal}).then(() => {})},
        limits: {receipts: 32, sessions: 2, calls: 4, dispatches: 4, cleanupMs: 500, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
        bindings: [
          {id: 'child_wait', body: null, executor: {release: async () => {}, execute: async (ctx: Parameters<import('./control/executor.ts').Executor['execute']>[0]) => {
            if (!ctx.continuation) return {continuation: {position: 'wait', state: null}, wait: {operation: 'io.read' as const}}
            return {status: 'completed' as const, value: ctx.resumption?.operation === 'io.read' ? ctx.resumption.message.value ?? null : null}
          }}},
          {id: 'entry', body: null, imports: {child_wait: 'child_wait'}, executor: {release: async () => {}, execute: async (ctx: Parameters<import('./control/executor.ts').Executor['execute']>[0]) => {
            if (!ctx.continuation) return {continuation: {position: 'start', state: null}, wait: {operation: 'call.start' as const, binding: 'child_wait', input: null}}
            if (ctx.resumption?.operation === 'call.start') return {continuation: {position: 'waiting', state: null}, wait: {operation: 'call.wait' as const, calls: [{id: ctx.resumption.id}]}}
            return {status: 'completed' as const, value: null}
          }}},
        ]}
      let runtime = assembleControl({...configuration, history: new History(configuration.id, store, options)})
      t.after(() => runtime.close())
      const grant = {scope: 'owner', entries: ['entry'], permissions: ['entry', 'child_wait'], deadline: 5000, deleteSessions: true as const}
      const started = await runtime.start('entry', null, {id: 'wfi-' + mode, scope: 'owner', persist: true, permissions: ['entry', 'child_wait'], deadline: 2000})
      const id = started.sessionId
      await ready.promise
      await runtime.suspend(id)
      await runtime.close()
      let attempts = 0
      const cleaning = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
      runtime = assembleControl({...configuration, bindings: mode === 'delete' ? [] : configuration.bindings,
        releaseSession: async () => {
          if (mode !== 'delete') return
          if (++attempts === 1) throw new Error('Resource owner refused release')
          cleaning.resolve()
          await finish.promise
        },
        history: new History(configuration.id, store, options)})
      const client = runtime.connect(grant)
      try {
        if (mode === 'stop') {
          await client.stopSession(id)
          await t.waitFor(async () => assert.equal((await runtime.read(id)).status, 'cancelled'), {timeout: 5000})
        } else if (mode === 'deadline') {
          currentTime = 2500
          const restored = await runtime.resume(id)
          const done = await restored.done
          assert.equal(done.thread.call.outcome?.status, 'deadline')
          assert.equal(done.thread.call.release, 'released')
        } else {
          await assert.rejects(runtime.release(id, 'another owner'), /outside the delegated scope/)
          await assert.rejects(client.deleteSession(id), /Resource release is unconfirmed/)
          await assert.rejects(runtime.resume(id), /deletion is in progress/)
          assert.deepEqual((await runtime.pending(null, 10, t.signal, 5000)).entries, [])
          const observer = runtime.observeActivation(id, t.signal)
          const deletion = client.deleteSession(id)
          await cleaning.promise
          const duplicate = client.deleteSession(id)
          finish.resolve()
          await Promise.all([deletion, duplicate])
          assert.equal(await observer, null)
          assert.equal(attempts, 2)
        }
        await client.deleteSession(id)
        await client.deleteSession(id)
        await assert.rejects(runtime.read(id), HistoryExpired)
      } finally {
        client.dispose()
      }
    })
  }
})

test('a supervisor can stop and delete its own sessions after a binding is retired', {timeout: 15000}, async t => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-stale-delete-'))
  const store = await SQLiteStore.open(join(directory.path, 'runtime.sqlite'), options)
  t.after(() => store.close())
  const host = {id: 'stale', identify: randomUUID, clock: new SystemClock(), custody: 'supervisor',
    history: new History('stale', store, options),
    limits: {receipts: 32, sessions: 4, calls: 8, dispatches: 4, cleanupMs: 500, valueBytes: 8192, io: {messages: 4, bytes: 8192}}}
  const started = Promise.withResolvers<void>()
  const original = assembleControl({...host, bindings: [
    {id: 'entry', body: null, imports: {io_read: 'io_read'}, executor: {
      async release() {},
      async execute(ctx) {
        if (ctx.input === 'park') return {continuation: {position: 'wait', state: null}, wait: {operation: 'io.read'}}
        started.resolve()
        await new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => resolve(), {once: true}))
        return {status: 'unknown', value: null}
      },
    }},
  ]})
  const access = {scope: 'owner', persist: true, permissions: ['entry', 'io_read'], deadline: Date.now() + 30000}
  const parked = (await original.start('entry', 'park', {...access, id: 'parked'})).sessionId
  await t.waitFor(async () => assert.equal((await original.read(parked)).status, 'waiting-for-input'))
  await original.suspend(parked)
  const detached = (await original.start('entry', null, {...access, id: 'detached'})).sessionId
  await started.promise
  await original.close()

  const other = assembleControl({...host, custody: 'other', bindings: []})
  try {await assert.rejects(other.release(detached), /active execution/)} finally {await other.close()}

  const runtime = assembleControl({...host, bindings: []})
  t.after(() => runtime.close())
  const client = runtime.connect({scope: 'owner', entries: [], permissions: [], deadline: access.deadline, deleteSessions: true})
  t.after(() => client.dispose())
  await assert.rejects(runtime.recoverOwned(t.signal), RetainedBindingUnavailable)
  await client.stopSession(parked)
  assert.equal((await runtime.read(parked)).status, 'cancelled')
  for (const id of [parked, detached]) {
    await client.deleteSession(id)
    await assert.rejects(runtime.read(id), HistoryExpired)
  }
})

test('released and suspended sessions with historical unknown child outcomes or failed child release can still be deleted', {timeout: 15000}, async t => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-unknown-delete-'))
  const store = await SQLiteStore.open(join(directory.path, 'runtime.sqlite'), options)
  t.after(() => store.close())
  const clock = {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})}
  const limits = {receipts: 16, sessions: 4, calls: 16, dispatches: 4, cleanupMs: 1000, valueBytes: 8192, io: {messages: 8, bytes: 4096}}
  const inFlight = Promise.withResolvers<void>()
  const crashInFlight = Promise.withResolvers<void>()
  const releaseCrash = Promise.withResolvers<void>()
  const makeRuntime = (custody: string, db: SQLiteStore) => assembleControl({
    id: 'unknown-delete', identify: randomUUID, clock, limits, custody,
    history: new History('unknown-delete', db, options),
    bindings: [
      {id: 'flaky', body: null, executor: {
        async release() {},
        async execute(ctx) {
          if (ctx.input === 'hang') {
            inFlight.resolve()
            await new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => resolve(), {once: true}))
            return {status: 'unknown', value: 'aborted in flight'}
          }
          if (ctx.input === 'crash-mid-flight') {
            crashInFlight.resolve()
            await releaseCrash.promise
            return {status: 'unknown', value: 'lost reply'}
          }
          return {status: 'unknown', value: 'uncertain effect'}
        },
      }},
      {id: 'entry', body: null, imports: {flaky: 'flaky', io_read: 'io_read'}, executor: {async release() {}, async execute(ctx) {
        if (ctx.input === 'cancel-during-unknown' || ctx.input === 'crash-during-unknown') {
          if (ctx.resumption?.operation === 'call') return {status: 'completed', value: null}
          return {continuation: {position: 'child', state: null}, wait: {operation: 'call', binding: 'flaky', input: ctx.input === 'crash-during-unknown' ? 'crash-mid-flight' : 'hang'}}
        }
        if (ctx.resumption?.operation === 'io.read') return {status: 'completed', value: null}
        if (ctx.resumption?.operation === 'call') return {continuation: {position: 'wait', state: null}, wait: {operation: 'io.read'}}
        return {continuation: {position: 'flaky', state: null}, wait: {operation: 'call', binding: 'flaky', input: 'once'}}
      }}},
    ],
  })
  const runtime = makeRuntime('host-1', store)
  const client = runtime.connect({scope: 'owner', entries: ['entry'], permissions: ['entry', 'flaky', 'io_read'], deadline: Date.now() + 30000, deleteSessions: true})
  t.after(() => client.dispose())

  // 1. A session cancelled while a child call returns outcome: 'unknown' must delete cleanly.
  const cancelled = await client.startSession({binding: 'entry', input: 'cancel-during-unknown', requestId: 'c1', persist: true}, t.signal, {attach: true})
  await inFlight.promise
  await client.stopSession(cancelled.sessionId)
  await cancelled.attachment!.done
  await client.deleteSession(cancelled.sessionId)
  await assert.rejects(runtime.read(cancelled.sessionId), HistoryExpired)

  // 2. A suspended WFI session that recorded an earlier 'unknown' child outcome must delete cleanly.
  const parked = await client.startSession({binding: 'entry', input: 'wfi-after-unknown', requestId: 'c2', persist: true}, t.signal)
  await t.waitFor(async () => assert.equal((await runtime.read(parked.sessionId)).status, 'waiting-for-input'), {timeout: 3000})
  await runtime.suspend(parked.sessionId)
  await client.deleteSession(parked.sessionId)
  await assert.rejects(runtime.read(parked.sessionId), HistoryExpired)

  // 3. A session whose child call was interrupted across a host restart as (outcome: 'unknown', release: 'failed') must delete cleanly once finished.
  const crashed = await client.startSession({binding: 'entry', input: 'crash-during-unknown', requestId: 'c3', persist: true}, t.signal)
  await crashInFlight.promise
  await runtime.close()
  releaseCrash.resolve()
  await store.close()
  const reopened = await SQLiteStore.open(join(directory.path, 'runtime.sqlite'), options)
  t.after(() => reopened.close())
  const next = makeRuntime('host-2', reopened)
  t.after(() => next.close())
  const nextClient = next.connect({scope: 'owner', entries: ['entry'], permissions: ['entry', 'flaky', 'io_read'], deadline: Date.now() + 30000, deleteSessions: true})
  t.after(() => nextClient.dispose())
  const recovered = await next.resume(crashed.sessionId)
  await recovered.done
  await nextClient.deleteSession(crashed.sessionId)
  await assert.rejects(next.read(crashed.sessionId), HistoryExpired)
})

test('durable suspend and resume preserve interactive generation turns, call_send, and reconstructed token usage', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-kernel-recovery-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const storeOptions = {...options, entries: 256}
  const store = await SQLiteStore.open(join(directory, 'state.db'), storeOptions)
  t.after(() => store.close())
  const observedTurns: number[] = []
  const open = () => assembleControl({
    id: 'kernel-recovery', identify: randomUUID, clock: new SystemClock(),
    history: new History('kernel-recovery', store, storeOptions),
    limits: {receipts: 64, sessions: 2, calls: 32, dispatches: 8, cleanupMs: 500, valueBytes: 8192, io: {messages: 8, bytes: 8192}},
    bindings: [
      {id: 'peer', body: null, imports: {model: 'model', io_write: 'io_write'}, executor: {proposalsOnly: true, async execute(ctx) {
        const pos = ctx.continuation?.position
        const turns = (ctx.continuation?.state as {turns: number} | undefined)?.turns ?? 0
        if (!pos) {
          return {continuation: {position: 'model', state: {turns}},
            wait: {operation: 'call', binding: 'model', input: {instructions: 'Peer.', input: ctx.input, tools: [], turns: [], notifications: [], output: {}, config: {}}}}
        }
        if (pos === 'model' && ctx.resumption?.operation === 'call') {
          if (ctx.resumption.outcome.status !== 'completed') return ctx.resumption.outcome
          const content = (ctx.resumption.outcome.value as {content: Value}).content
          return {continuation: {position: 'write', state: {turns: turns + 1, last: content}},
            wait: {operation: 'call', binding: 'io_write', input: {value: content}, io: {output: 'parent'}}}
        }
        if (pos === 'write' && ctx.resumption?.operation === 'call') {
          const state = ctx.continuation!.state as {turns: number; last: Value}
          if (state.turns >= 2) return {status: 'completed', value: state.last}
          return {continuation: {position: 'read', state}, wait: {operation: 'io.read'}}
        }
        if (pos === 'read' && ctx.resumption?.operation === 'io.read') {
          const state = ctx.continuation!.state as {turns: number; last: Value}
          if (ctx.resumption.message.done) return {status: 'completed', value: state.last}
          return {continuation: {position: 'model', state},
            wait: {operation: 'call', binding: 'model', input: {instructions: 'Peer.', input: ctx.input, userInput: [ctx.resumption.message.value], tools: [], notifications: [], output: {}, config: {},
              turns: Array.from({length: state.turns}, (_, i) => ({id: 't' + i, response: {state: {t: i}, usage: {inputTokens: 15, totalTokens: 25}, calls: [], content: state.last}, results: [], notifications: []}))}}}
        }
        throw new Error('Unexpected peer state: ' + String(pos))
      }}},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        const input = ctx.input as GenerationInput
        observedTurns.push(input.turns.length)
        return {status: 'completed', value: {state: {t: input.turns.length}, usage: {inputTokens: 15, totalTokens: 25},
          calls: [], content: `turn-${input.turns.length}:${JSON.stringify(input.userInput ?? input.input)}`}}
      }}},
      {id: 'session-entry', body: null, imports: {peer: 'peer', call_send: 'call_send'},
        executor: {proposalsOnly: true, async execute(ctx) {
          const step = ctx.continuation?.position
          if (!step) {
            return {continuation: {position: 'started-peer', state: null},
              wait: {operation: 'call.start', binding: 'peer', input: 'hello'}}
          }
          if (step === 'started-peer' && ctx.resumption?.operation === 'call.start') {
            return {continuation: {position: 'read-first', state: {peer: ctx.resumption.id}},
              wait: {operation: 'call.read', id: ctx.resumption.id}}
          }
          if (step === 'read-first' && ctx.resumption?.operation === 'call.read') {
            if (ctx.resumption.message.done) throw new Error('unexpected EOF')
            const state = ctx.continuation!.state as {peer: string}
            return {continuation: {position: 'await-trigger', state: {...state, first: ctx.resumption.message.value, turns: ['left']}},
              wait: {operation: 'io.read'}}
          }
          if (step === 'await-trigger' && ctx.resumption?.operation === 'io.read') {
            const state = ctx.continuation!.state as {peer: string; first: Value}
            return {continuation: {position: 'sent-peer', state},
              wait: {operation: 'call', binding: 'call_send', input: {call: state.peer, value: 'wake-after-restart'}}}
          }
          if (step === 'sent-peer' && ctx.resumption?.operation === 'call') {
            const state = ctx.continuation!.state as {peer: string; first: Value}
            return {continuation: {position: 'read-second', state},
              wait: {operation: 'call.read', id: state.peer}}
          }
          if (step === 'read-second' && ctx.resumption?.operation === 'call.read') {
            if (ctx.resumption.message.done) throw new Error('unexpected EOF')
            const state = ctx.continuation!.state as {peer: string; first: Value}
            return {continuation: {position: 'joined-peer', state: {...state, second: ctx.resumption.message.value}},
              wait: {operation: 'call.wait', calls: [{id: state.peer}]}}
          }
          if (step === 'joined-peer' && ctx.resumption?.operation === 'call.wait') {
            const state = ctx.continuation!.state as {first: Value; second: Value}
            return {status: 'completed', value: {first: state.first, second: state.second}}
          }
          throw new Error('Unexpected recovery state: ' + String(step))
        }}},
    ],
  })
  const permissions = ['session-entry', 'peer', 'model', 'io_write', 'call_send']
  const first = open()
  const argument = {instructions: 'user data', toolsRef: 'local', turns: []}
  const {sessionId, attachment} = await first.start('session-entry', argument, {id: 'kernel-rec', persist: true, permissions, deadline: Date.now() + 30000})
  // Wait until session-entry is parked on io.read AND its background peer child is parked too.
  await t.waitFor(() => {
    const view = attachment!.view.thread.call
    assert.equal(view.suspension?.wait.operation, 'io.read')
    const state = view.suspension?.continuation.state as {peer: string}
    assert.equal(attachment!.readCall(state.peer).suspension?.wait.operation, 'io.read')
  }, {timeout: 5000})
  await first.suspend(sessionId)
  await first.close()

  // Fresh engine resumes from SQLite: interactive peer survives, and Session usage reconstructs exact token counts!
  const second = open()
  t.after(() => second.close())
  const restored = await second.resume(sessionId)
  assert.deepEqual(restored.view.thread.call.input.value, argument)
  assert.deepEqual((restored.view.thread.call.suspension!.continuation.state as {turns: string[]}).turns, ['left'])
  await restored.send('go', 'trigger-1')
  const done = await restored.done
  assert.equal(done.thread.call.outcome?.status, 'completed', done.thread.call.error ?? JSON.stringify(done.thread.call.outcome))
  assert.deepEqual(done.thread.call.outcome!.value, {
    first: 'turn-0:"hello"',
    second: 'turn-1:["wake-after-restart"]',
  })
  const observed = await second.read(sessionId, t.signal)
  assert.deepEqual(observed.usage, {inputTokens: 30, outputTokens: 20, cachedTokens: 0, lastInputTokens: 15})
  assert.deepEqual(observedTurns, [0, 1])
})

test('host shutdown detaches active durable sessions with in-flight native work without cancelling them and recoverOwned resumes them', {timeout: 15000}, async t => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-detach-durable-'))
  const store = await SQLiteStore.open(join(directory.path, 'state.db'), options)
  t.after(() => store.close())
  const inFlight = Promise.withResolvers<void>()
  let releases = 0, workCalls = 0
  const makeHost = () => assembleControl({
    id: 'detach-test',
    custody: 'local-host',
    identify: randomUUID,
    clock: new SystemClock(),
    history: new History('detach-test', store, options),
    limits: {receipts: 32, sessions: 4, calls: 16, dispatches: 4, cleanupMs: 1000, valueBytes: 8192, io: {messages: 8, bytes: 8192}},
    bindings: [
      {id: 'work', body: null, executor: {
        async release() {releases++},
        async execute(ctx) {
          workCalls++
          if (ctx.input === 'turn-1') {
            inFlight.resolve()
            // Well-behaved native executor that immediately exits when its signal aborts.
            await new Promise<void>((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), {once: true}))
          }
          return {status: 'completed' as const, value: `${String(ctx.input)}-ok`}
        },
      }},
      {id: 'entry', body: null, imports: {work: 'work', io_read: 'io_read'}, executor: {proposalsOnly: true, async execute(ctx) {
        const state = (ctx.continuation?.state ?? {outcomes: []}) as {outcomes: import('./memory/value.ts').Value[]}
        if (ctx.resumption?.operation === 'io.read') {
          if (ctx.resumption.message.done) return {status: 'completed' as const, value: state.outcomes}
          return {continuation: {position: 'work', state}, wait: {operation: 'call' as const, binding: 'work', input: ctx.resumption.message.value}}
        }
        if (ctx.resumption?.operation === 'call') {
          const next = {outcomes: [...state.outcomes, ctx.resumption.outcome]}
          return {continuation: {position: 'read', state: next}, wait: {operation: 'io.read' as const}}
        }
        return {continuation: {position: 'read', state}, wait: {operation: 'io.read' as const}}
      }}},
    ],
  })

  const host1 = makeHost()
  const admitted = await host1.start('entry', null, {id: 'shell-durable', scope: 'owner', persist: true, permissions: ['entry', 'work', 'io_read'], deadline: Date.now() + 30000})
  await host1.send(admitted.sessionId, 'turn-1', 'req-1')
  await inFlight.promise

  // Graceful host shutdown must detach (not cancel!) the durable session and physically release local work.
  await host1.close()
  assert.equal(host1.active, 0)
  assert.equal(releases, 1)

  // Next host recovers owned sessions automatically; the interrupted turn settles as unknown and the session returns to waiting-for-input.
  const host2 = makeHost()
  t.after(() => host2.close())
  await host2.recoverOwned(t.signal)
  await t.waitFor(async () => {
    const view = await host2.read(admitted.sessionId, t.signal)
    assert.equal(view.status, 'waiting-for-input')
    assert.equal(view.call.outcome, null)
  }, {timeout: 5000})

  // The operator can continue working in the exact same durable session!
  await host2.send(admitted.sessionId, 'turn-2', 'req-2')
  await host2.endInput(admitted.sessionId)
  const final = await host2.waitSession('owner', admitted.sessionId, undefined, t.signal, 'terminal')
  assert.equal(final.status, 'completed')
  assert.deepEqual(final.outcome, {
    status: 'completed',
    value: [{status: 'unknown', value: null}, {status: 'completed', value: 'turn-2-ok'}],
  })
  assert.equal(workCalls, 2, 'Interrupted in-flight call must not be re-executed')
})

