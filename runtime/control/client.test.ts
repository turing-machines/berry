import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate, setTimeout as delay} from 'node:timers/promises'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {assembleControl, SessionCatalog} from '../runtime.ts'
import type {Executor} from './executor.ts'
import {History} from '../history/history.ts'
import {PreparedFile} from '../memory/file.ts'
import {SQLiteStore} from '../../adapters/storage/sqlite.ts'

const clock = {now: Date.now, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})}
const limits = {sessions: 4, calls: 4, dispatches: 2, receipts: 16, cleanupMs: 1000, valueBytes: 2048, io: {messages: 2, bytes: 1024}}

test('a delayed caller read cannot observe a sibling outcome accepted after its admission', {timeout: 5000}, async t => {
  const finish = Promise.withResolvers<void>(), inspect = Promise.withResolvers<void>()
  const runtime = assembleControl({id: 'admission', identify: randomUUID, clock, limits, bindings: [
    {id: 'parent', body: null, imports: {slow: 'slow', reader: 'reader'}, executor: {
      observe: (_body, _input, _position, query, outcome) => outcome(String(query))?.value ?? 'pending',
      async execute(ctx) {
        const slow = await ctx.call('slow', null)
        const reader = await ctx.call('reader', slow.id)
        finish.resolve()
        await slow.wait()
        inspect.resolve()
        return reader.wait()
      }, async release() {}}},
    {id: 'slow', body: null, executor: {async execute() {await finish.promise; return {status: 'completed', value: 'late'}}, async release() {}}},
    {id: 'reader', body: null, executor: {readsCaller: true, async execute(ctx) {
      await inspect.promise
      assert.equal(await ctx.callerGrant!.observe!(ctx.input), 'pending')
      await assert.rejects(ctx.callerGrant!.observe!(ctx.sessionId + '/call/1'), /outside the caller context/)
      return {status: 'completed', value: 'fenced'}
    }, async release() {}}},
  ]})
  t.after(() => runtime.close())
  const {attachment} = await runtime.start('parent', null, {deadline: Date.now() + 4000, permissions: ['parent','slow','reader']})
  assert.deepEqual((await attachment!.done).thread.call.outcome, {status: 'completed', value: 'fenced'})
})

test('scoped embedding admits independent work without exposing engine ownership', {timeout: 10000}, async t => {
  let effects = 0, forbidden = 0
  const executor: Executor = {release: async () => {}, execute: async ctx => {
    effects++
    await ctx.io.write(ctx.input)
    const message = await ctx.io.read()
    return {status: 'completed', value: message.done ? null : message.value}
  }}
  const runtime = assembleControl({id: 'embedded', identify: randomUUID, clock, limits, bindings: [
    {id: 'entry', body: null, executor},
    {id: 'secret', body: null, executor: {release: async () => {}, execute: async () => {forbidden++; return {status: 'completed', value: null}}}},
  ]})
  t.after(() => runtime.close())
  const grant = {scope: 'one', entries: ['entry'], permissions: ['entry'], deadline: Date.now() + 8000}
  const first = runtime.connect(grant)
  const second = runtime.connect({...grant, scope: 'one/two'})
  grant.permissions.push('secret')
  grant.deadline += 10000
  await assert.rejects(first.startSession({binding: 'secret', input: null, requestId: 'denied'}), /not permitted/)
  await assert.rejects(first.startSession({binding: 'entry', input: null, requestId: 'denied', permissions: ['entry', 'secret']}), /not permitted/)
  await assert.rejects(first.startSession({binding: 'entry', input: null, requestId: 'denied', deadline: grant.deadline}), /deadline/)
  const a = await first.startSession({binding: 'entry', input: 'first', requestId: 'two/job'}, undefined, {attach: true})
  const b = await second.startSession({binding: 'entry', input: 'second', requestId: 'job'}, undefined, {attach: true})
  assert.notEqual(a.sessionId, b.sessionId, 'Scope/request separators cannot alias another admitted identity')
  assert.deepEqual(await a.attachment!.read(AbortSignal.timeout(2000)), {done: false, value: 'first'})
  assert.deepEqual(await b.attachment!.read(AbortSignal.timeout(2000)), {done: false, value: 'second'})
  assert.equal(effects, 2)
  assert.equal(forbidden, 0)
  await assert.rejects(first.readSession(b.sessionId), /delegated scope/)
  await assert.rejects(first.streamSessionEvents(b.sessionId, {}, t.signal), /delegated scope/)
  await assert.rejects(first.writeSessionInput(b.sessionId, {value: 'foreign', requestId: 'message'}), /delegated scope/)
  await assert.rejects(first.stopSession(b.sessionId), /delegated scope/)
  await assert.rejects(first.closeSessionInput(b.sessionId), /delegated scope/)
  const replay = await first.startSession({binding: 'entry', input: 'first', requestId: 'two/job'})
  assert.equal(replay.sessionId, a.sessionId)
  assert.deepEqual(replay.receipt, a.receipt)
  await assert.rejects(first.startSession({binding: 'entry', input: 'changed', requestId: 'two/job'}), /different admission/)
  first.dispose()
  await assert.rejects(first.streamSessionEvents(a.sessionId, {}, t.signal), /detached/)
  await assert.rejects(first.writeSessionInput(a.sessionId, {value: 'detached', requestId: 'message'}), /detached/)
  await assert.rejects(first.startSession({binding: 'entry', input: null, requestId: 'late'}), /detached/)
  assert.equal(runtime.active, 2, 'Detachment cannot cancel host-owned work')
  const connected = runtime.connect({...grant, permissions: ['entry']})
  const attached = await connected.readSession(a.sessionId)
  assert.equal(attached.id, a.sessionId)
  assert.equal(attached.generation, a.attachment!.view.generation)
  const stopReading = new AbortController()
  const output = await connected.streamSessionEvents(a.sessionId, {}, stopReading.signal)
  const firstOutput = await output.next()
  assert.equal(firstOutput.value?.value, 'first')
  const reading = output.next()
  stopReading.abort(new Error('Observer left'))
  await assert.rejects(reading, /Observer left/)
  assert.equal((await connected.readSession(a.sessionId)).call.outcome, null)
  await connected.writeSessionInput(a.sessionId, {value: 'accepted', requestId: 'message'})
  await second.writeSessionInput(b.sessionId, {value: 'other', requestId: 'message'})
  assert.equal((await a.attachment!.done).thread.call.outcome?.value, 'accepted')
  assert.equal((await b.attachment!.done).thread.call.outcome?.value, 'other')
  assert.equal(effects, 2)
  assert.equal(runtime.active, 0)
  await assert.rejects(connected.streamSessionEvents(a.sessionId, {}, t.signal), /not active/, 'A released volatile session cannot be restarted by attachment')
  const manager = runtime.connect({...grant, entries: ['entry'], permissions: ['entry'], deleteSessions: true})
  try {
    const temporary = await manager.startSession({binding: 'entry', input: 'temporary', requestId: 'remove'}, undefined, {attach: true})
    await temporary.attachment!.read(t.signal)
    await manager.deleteSession(temporary.sessionId)
    await manager.deleteSession(temporary.sessionId)
    assert.equal((await temporary.attachment!.done).thread.call.release, 'released')
    assert.equal((await manager.listSessions({}, t.signal)).items.some(item => item.id === temporary.sessionId), false)
  } finally {manager.dispose()}
  const final = await runtime.start('entry', 'host', {permissions: ['entry'], deadline: Date.now() + 2000})
  await final.attachment!.endInput()
  assert.equal((await final.attachment!.done).thread.call.outcome?.status, 'completed', 'The borrowed engine remains usable')
})

const storage = {entries: 32, valueBytes: 32768, pending: 8, timeoutMs: 25000}

async function savedStore(t: TestContext, prefix: string, config = storage) {
  const owners = new AsyncDisposableStack()
  t.after(() => owners.disposeAsync())
  const directory = await mkdtemp(join(tmpdir(), prefix))
  owners.defer(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'state.db')
  const store = await SQLiteStore.open(path, config)
  owners.defer(() => store.close())
  return {store, path, owners}
}

test('a session branches at one committed admission or outcome with new authority and one receipt', {timeout: 30000}, async t => {
  const {store, owners} = await savedStore(t, 'berry-branch-')
  const history = new History('branch', store, storage)
  const ran: string[] = []
  const parent: Executor = {proposalsOnly: true, async release() {}, async execute(ctx) {
    if (ctx.resumption?.operation === 'call') {
      ran.push('finish')
      return {status: 'completed', value: [ctx.input, ctx.resumption.outcome.value]}
    }
    ran.push('begin')
    return {continuation: {position: 'done', state: null}, wait: {operation: 'call', binding: 'task', input: ctx.input}}
  }}
  const task: Executor = {async release() {}, async execute(ctx) {
    ran.push(String(ctx.body.value))
    return {status: 'completed', value: [ctx.input, ctx.body.value]}
  }}
  const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, clock, limits: {...limits, valueBytes: 4096}, history,
    bindings: ['old', 'new'].flatMap(version => [
      {id: version, imports: {task: version + '-task'}, body: null, executor: parent},
      {id: version + '-task', body: version, executor: task},
    ])})
  owners.defer(async () => {await runtime.close()})
  const grant = {scope: 'owner', entries: ['old', 'new'], permissions: ['old', 'old-task', 'new', 'new-task'], deadline: Date.now() + 29000, deleteSessions: true as const}
  const client = runtime.connect(grant)
  const {sessionId: id, attachment} = await client.startSession({binding: 'old', input: 'original', persist: true, requestId: 'original'}, t.signal, {attach: true})
  await attachment!.done
  const source = await client.readSession(id)
  const page = await client.history.readEntries(id, {}, t.signal)
  const before = page.entries.find(e => e.call !== source.call.id && (e.type === 'call.input' || e.type === 'tool.call'))!
  const after = page.entries.find(e => e.call === before.call && (e.type === 'call.outcome' || e.type === 'tool.result'))!
  assert.ok(after, JSON.stringify(page))
  const done = async (session: string) => {
    await (await runtime.observeActivation(session, t.signal))?.done
    return client.readSession(session)
  }
  const command = {position: after.position, mode: 'call', requestId: 'test', binding: 'new', allowEffects: true} as const
  await assert.rejects(runtime.connect({...grant, scope: 'foreign'}).forkSession(id, command), /delegated scope/)
  await assert.rejects(client.forkSession(id, {...command, position: 'bad'}), /position/i)
  const repeat = await client.forkSession(id, command)
  const isolated = await done(repeat.sessionId)
  assert.deepEqual(isolated.call.outcome, {status: 'completed', value: ['original', 'new']})
  assert.equal(isolated.origin?.call, before.call)
  assert.equal(isolated.origin?.session, id)
  assert.notEqual(isolated.call.id, before.call)
  assert.deepEqual(await client.forkSession(id, command), repeat)
  await assert.rejects(client.forkSession(id, {...command, position: before.position}), /different admission/)
  const safe = await client.forkSession(id, {position: before.position, mode: 'call', requestId: 'safe'})
  assert.match(JSON.stringify((await done(safe.sessionId)).call.outcome), /allowEffects/)
  const resume = await client.forkSession(id, {...command, mode: 'continue', position: before.position, requestId: 'resume'})
  assert.deepEqual((await done(resume.sessionId)).call.outcome, {status: 'completed', value: ['original', ['original', 'new']]})
  const late = await client.forkSession(id, {...command, mode: 'continue', requestId: 'late'})
  const result = await done(late.sessionId)
  assert.deepEqual(result.call.outcome, source.call.outcome)
  assert.deepEqual(ran, ['begin', 'old', 'finish', 'new', 'new', 'finish', 'finish'])
  assert.deepEqual(await client.readSession(id), source)
  assert.deepEqual(await client.history.readEntries(id, {}, t.signal), page)
  await client.deleteSession(id)
  assert.deepEqual(await client.readSession(late.sessionId), result)
  assert.deepEqual(await client.forkSession(id, command), repeat)
  const inner = (await client.history.readEntries(repeat.sessionId, {}, t.signal)).entries[0]!
  const replay = await client.forkSession(repeat.sessionId, {position: inner.position, requestId: 'again', mode: 'call', allowEffects: true})
  assert.deepEqual((await done(replay.sessionId)).call.outcome, isolated.call.outcome)
  const switched = await client.forkSession(repeat.sessionId, {...command, position: inner.position, requestId: 'switch', binding: 'old'})
  assert.deepEqual((await done(switched.sessionId)).call.outcome, {status: 'completed', value: ['original', 'old']})
  const shared = await client.history.readEntries(late.sessionId, {ancestors: true, limit: 2}, t.signal)
  assert.deepEqual(shared.entries.map(e => e.call), [source.call.id, before.call])
  const next = await client.history.readEntries(late.sessionId, {ancestors: true, cursor: shared.next!}, t.signal)
  assert.deepEqual(next.entries.map(e => e.call), [before.call, result.call.id])
  assert.equal(next.next, null)
  const old = shared.entries[1]!
  assert.notEqual(old.position, before.position)
  const recut = await client.forkSession(late.sessionId, {...command, mode: 'continue', position: old.position, requestId: 'earlier'})
  assert.deepEqual((await done(recut.sessionId)).call.outcome, (await done(resume.sessionId)).call.outcome)
})

test('branches share one history prefix and survive deletion of intermediate owners and restart', {timeout: 30000}, async t => {
  const {store, path, owners} = await savedStore(t, 'berry-tree-')
  const grant = {scope: 'owner', entries: ['program'], permissions: ['program','state_write','state_read'], deadline: Date.now() + 29000, deleteSessions: true as const}
  const access = {state: {scope: ['team', 'scratch']}}
  const executor: Executor = {proposalsOnly: true, async release() {}, async execute(ctx) {
    const next = (position: string) => ({position, state: null})
    const step = ctx.continuation?.position
    if (ctx.resumption?.operation === 'call' && ctx.resumption.outcome.status !== 'completed') return ctx.resumption.outcome
    if (!step || step === 'edit') {
      const value = ctx.resumption?.operation === 'io.read' && !ctx.resumption.message.done ? ctx.resumption.message.value : 'initial'
      return {continuation: next(step ? 'changed' : 'initial'), wait: {operation: 'call', access,
        binding: 'state_write', input: {key: 'k', version: step ? 1 : 0, value}}}
    }
    if (step === 'initial' || step === 'changed') return {
      continuation: next(step === 'initial' ? 'edit' : 'finish'), wait: {operation: 'io.read', remember: true}}
    if (step === 'finish') return {continuation: next('done'), wait: {operation: 'call', access, binding: 'state_read', input: {key: 'k'}}}
    if (ctx.resumption?.operation !== 'call') throw new Error('Missing read result')
    return {status: 'completed', value: [ctx.resumption.outcome.value, await ctx.io.previous!.read(0), await ctx.io.previous!.read(1)]}
  }}
  const open = (db: typeof store) => {
    const history = new History('tree', db, storage)
    const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, clock, limits: {...limits, valueBytes: 4096}, history,
      bindings: [{id: 'program', body: null, imports: {state_write: 'state_write', state_read: 'state_read'}, executor}]})
    owners.defer(async () => {await runtime.close()})
    return {client: runtime.connect(grant), runtime}
  }
  const {runtime, client} = open(store)
  const wait = async (id: string, since?: number) => {
    const view = await runtime.waitSession(grant.scope, id, since, t.signal, 'settled')
    assert.equal(view.status, 'waiting-for-input', JSON.stringify(view))
    return view.revision
  }
  const cut = async (id: string) => {
    const events = (await client.history.readEntries(id, {order: 'desc'}, t.signal)).entries
    const event = events.find(e => e.type === 'call.outcome' || e.type === 'tool.result')
    assert.ok(event)
    return event.position
  }
  const write = async (id: string, value: string) => {
    const {revision} = await client.writeSessionInput(id, {value, requestId: 'edit'})
    await wait(id, revision)
  }
  const fork = async (id: string, position: string, requestId: string) => {
    const admission = await client.forkSession(id, {mode: 'continue', position, requestId}, t.signal)
    await wait(admission.sessionId)
    return admission.sessionId
  }
  const a = (await client.startSession({binding: 'program', input: null, requestId: 'a', persist: true})).sessionId
  await wait(a)
  const from = await cut(a)
  await write(a, 'A')
  const b = await fork(a, from, 'b')
  await write(b, 'B')
  const c = await fork(b, await cut(b), 'c')
  const d = await fork(a, from, 'd')
  await write(d, 'D')
  await runtime.suspend(c)
  await runtime.suspend(d)
  const counts = () => {
    using db = new DatabaseSync(path, {readOnly: true})
    return {...db.prepare(`SELECT
      (SELECT count(*) FROM state) AS changes,
      (SELECT count(*) FROM sessions WHERE base_sid IS NOT NULL) AS edges,
      (SELECT count(*) FROM entities e JOIN sessions s USING(sid) WHERE s.base_sid IS NOT NULL
        AND e.entity='call' AND e.revision=s.recorded_from AND e.status='completed') AS copied,
      (SELECT count(*) FROM session_blobs b JOIN sessions s USING(sid)
        JOIN session_blobs source ON source.sid=s.base_sid AND source.blob_id=b.blob_id
        AND source.revision<s.recorded_from) AS duplicates`).get()}
  }
  assert.deepEqual(counts(), {changes: 4, edges: 3, copied: 0, duplicates: 0})
  for (const id of [b, a]) await client.deleteSession(id)
  await runtime.close()
  await store.close()
  const reopened = await SQLiteStore.open(path, storage)
  owners.defer(() => reopened.close())
  const successor = open(reopened)
  for (const [id, value] of [[c, 'B'], [d, 'D']] as const) {
    const handle = await successor.runtime.resume(id)
    await handle.send('final', 'finish')
    const result = await handle.done
    assert.deepEqual(result.thread.call.outcome, {status: 'completed', value: [{key: 'k', version: 2, value}, value, 'final']})
    await successor.client.deleteSession(id)
  }
  assert.deepEqual(counts(), {changes: 0, edges: 0, copied: 0, duplicates: 0})
})

test('a branch resumes a published thread without lending the parent address to clients', {timeout: 30000}, async t => {
  const {store, owners} = await savedStore(t, 'berry-thread-branch-')
  const history = new History('threads', store, storage)
  const imports = {thread_spawn: 'thread_spawn', thread_publish: 'thread_publish', thread_read: 'thread_read'}
  const entry: Executor = {proposalsOnly: true, async execute(ctx) {
    const position = ctx.continuation?.position
    const thread = ctx.continuation?.state
    const result = ctx.resumption?.operation === 'call' && ctx.resumption.outcome
    if (result && result.status !== 'completed') return result
    if (ctx.input === 'child') {
      if (ctx.resumption?.operation === 'io.read') return {status: 'completed', value: ctx.resumption.message}
      return {continuation: {position: 'reply', state: null}, wait: {operation: 'io.read'}}
    }
    if (!position) return {continuation: {position: 'publish', state: null},
      wait: {operation: 'call', binding: 'thread_spawn', input: {input: 'child'}}}
    if (position === 'publish' && result) {
      const {thread} = result.value as {thread: string}
      return {continuation: {position: 'listen', state: thread}, wait: {operation: 'call', binding: 'thread_publish', input: {thread, expose: 'duplex'}}}
    }
    if (position === 'listen' && thread) return {continuation: {position: 'join', state: thread}, wait: {operation: 'io.read'}}
    if (position === 'join' && thread) return {continuation: {position: 'done', state: null},
      wait: {operation: 'call', binding: 'thread_read', input: {thread, mode: 'wait'}}}
    if (!result) throw new Error('Missing published thread')
    return result
  }}
  const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, clock, limits: {...limits, calls: 7, valueBytes: 4096}, history,
    bindings: [{id: 'program', body: null, imports, executor: entry}]})
  owners.defer(async () => {await runtime.close()})
  const client = runtime.connect({scope: 'owner', entries: ['program'], permissions: ['program', ...Object.keys(imports)],
    deadline: Date.now() + 29000, deleteSessions: true})
  const {sessionId: original} = await client.startSession({binding: 'program', input: null, requestId: 'original', persist: true})
  const settled = async (id: string) => {
    const view = await runtime.waitSession('owner', id, undefined, t.signal, 'settled')
    assert.equal(view.status, 'waiting-for-input', JSON.stringify(view))
  }
  await settled(original)
  const page = await client.history.readEntries(original, {}, t.signal)
  const published = page.entries.find(e => e.type === 'thread.published')!
  const completed = page.entries.find(e => e.binding === 'thread_publish' && e.type === 'call.outcome')!
  assert.ok(completed && published, JSON.stringify(page))
  const {sessionId: id} = await client.forkSession(original, {position: completed.position, mode: 'continue', requestId: 'again', allowEffects: true})
  await settled(id)
  await runtime.suspend(id)
  const send = (thread: string) => client.writeSessionInput(id, {thread, requestId: 'child', value: 'isolated'}, t.signal)
  await assert.rejects(send(published.thread), /no published input/)
  await send(published.thread.replace(original, id))
  await client.writeSessionInput(id, {value: 'join', requestId: 'root'})
  await (await runtime.observeActivation(id, t.signal))?.done
  const result = (await client.readSession(id)).call.outcome
  assert.equal(result?.status, 'completed', JSON.stringify(result))
  assert.match(JSON.stringify(result), /isolated/)
  await settled(original)
  await client.deleteSession(original)
  await client.deleteSession(id)
})

test('a concurrent fork cannot cross a second outcome or repeat an in-flight effect', {timeout: 30000}, async t => {
  const {store, owners} = await savedStore(t, 'berry-branch-race-')
  const history = new History('concurrent', store, storage)
  const entered = Promise.withResolvers<void>(), joined = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const effects: string[] = []
  const parent: Executor = {proposalsOnly: true, async execute(ctx) {
    if (!ctx.continuation) return {continuation: {position: 'join', state: null}, wait: {operation: 'call.batch',
      calls: ['slow', 'fast'].map(input => ({binding: 'effect', input}))}}
    if (ctx.resumption?.operation === 'call.batch') return {
      continuation: {position: 'first', state: ctx.resumption.ids},
      wait: {operation: 'call.wait', calls: ctx.resumption.ids.map(id => ({id}))}}
    const ids = ctx.continuation.state as string[]
    if (ctx.continuation.position === 'first') {
      joined.resolve()
      return {continuation: {position: 'done', state: ids}, wait: {operation: 'call.wait', all: true, calls: ids.map(id => ({id}))}}
    }
    return {status: 'completed', value: ids.map(id => ctx.completed(id, 'drained')!.value)}
  }}
  const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, clock, limits: {...limits, valueBytes: 4096}, history,
    bindings: [{id: 'program', body: null, executor: parent, imports: {effect: 'effect'}},
      {id: 'effect', body: null, executor: {async execute(ctx) {
        effects.push(String(ctx.input))
        if (ctx.input === 'slow') {entered.resolve(); await finish.promise}
        else await entered.promise
        return {status: 'completed', value: ctx.input}
      }}}]})
  owners.defer(async () => {finish.resolve(); await runtime.close()})
  const client = runtime.connect({scope: 'owner', entries: ['program'], permissions: ['program', 'effect'], deadline: Date.now() + 29000})
  const {sessionId: id, attachment} = await client.startSession({binding: 'program', input: null, persist: true, requestId: 'original'}, t.signal, {attach: true})
  const outcomes = async () => (await client.history.readEntries(id, {}, t.signal)).entries.filter(e => e.type === 'call.outcome' && e.binding === 'effect')
  await joined.promise
  const fast = (await outcomes())[0]!
  const cut = (position: string) => client.forkSession(id, {position, mode: 'continue', requestId: 'branch'}, t.signal)
  await assert.rejects(cut(fast.position), /in flight/)
  finish.resolve()
  const original = (await attachment!.done).thread.call.outcome
  assert.deepEqual(original, {status: 'completed', value: ['slow', 'fast']})
  await assert.rejects(cut(fast.position), /settled checkpoint/)
  const slow = (await outcomes())[1]!
  const [a, b] = await Promise.all([cut(slow.position), cut(slow.position)])
  assert.deepEqual(a, b)
  const branch = await runtime.waitSession('owner', a.sessionId, undefined, t.signal)
  assert.deepEqual(branch.outcome, original)
  assert.deepEqual(effects.sort(), ['fast', 'slow'])
})

test('a session branch reuses settled model turns and tool receipts across a program change and recovery', {timeout: 30000}, async t => {
  const {createGenerationExecutor} = await import('../routines/generation.ts')
  const {generation} = await import('../models/generation.ts')
  const config = {...storage, entries: 128, valueBytes: 131072}
  const {store, owners} = await savedStore(t, 'berry-model-branch-', config)
  const history = new History('branch-model', store, config)
  const requests: {id: string; input: import('../models/generation.ts').GenerationInput}[] = []
  let effects = 0
  const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, clock, history,
    limits: {...limits, calls: 16, valueBytes: 16384, io: {messages: 8, bytes: 8192}},
    bindings: [
      ...['old', 'revised'].map(id => ({id, body: {tools: ['tool'], version: id}, imports: {tool: 'tool', __model__: 'model'},
        executor: createGenerationExecutor({instructions: id, interactive: true, stream: false})})),
      {id: 'tool', body: null, input: {type: 'object'}, executor: {async execute() {
        effects++
        return {status: 'completed', value: 'settled evidence'}
      }}},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        const input = ctx.input as import('../models/generation.ts').GenerationInput
        requests.push({id: ctx.sessionId, input})
        const calls = input.turns.length ? [] : [{id: 'provider-id', binding: 'tool', input: {}}]
        return {status: 'completed', value: {content: calls.length ? '' : 'ok', calls, state: 'private-provider-state', usage: null}}
      }}},
    ]})
  owners.defer(async () => {await runtime.close()})
  const client = runtime.connect({scope: 'owner', entries: ['old', 'revised'], permissions: ['old', 'revised', 'tool', 'model'],
    deadline: Date.now() + 29000, deleteSessions: true})
  const wait = async (id: string, revision?: number) => {
    const view = await runtime.waitSession('owner', id, revision, t.signal, 'settled')
    assert.equal(view.status, 'waiting-for-input', JSON.stringify(view))
  }
  const {sessionId: original} = await client.startSession({binding: 'old', input: 'question', persist: true, requestId: 'original'})
  await wait(original)
  const page = await client.history.readEntries(original, {}, t.signal)
  const point = page.entries.find(e => e.type === 'tool.result')
  assert.ok(point, JSON.stringify(page))
  const {sessionId: id} = await client.forkSession(original, {position: point.position, mode: 'continue',
    requestId: 'revised', binding: 'revised', allowEffects: true})
  await wait(id)
  assert.equal(effects, 1)
  const calls = requests.filter(req => req.id === id)
  assert.equal(calls.length, 1)
  const next = calls[0]!.input
  assert.equal(next.instructions, 'revised')
  assert.equal(next.turns[0]!.response.state, null)
  assert.equal(next.turns[0]!.response.calls[0]!.id, 'provider-id')
  assert.ok(next.turns[0]!.id.startsWith(id + '/'))
  assert.match(JSON.stringify(next), /settled evidence/)
  await runtime.suspend(id)
  await client.deleteSession(original)
  const entries = await client.history.readEntries(id, {ancestors: true}, t.signal)
  assert.equal(entries.entries.filter(e => e.type === 'model.request').length, 2)
  assert.doesNotMatch(JSON.stringify(entries), /private-provider-state/)
  const receipt = await client.writeSessionInput(id, {value: 'more', requestId: 'follow'})
  await wait(id, receipt.revision)
  assert.equal(effects, 1)
  const last = requests.at(-1)!.input
  assert.match(JSON.stringify(last), /settled evidence/)
  assert.match(JSON.stringify(last.userInput), /more/)
  await client.deleteSession(id)
})

test('scoped retained reads survive client and engine loss without activating execution', {timeout: 60000}, async t => {
  const {store, path, owners} = await savedStore(t, 'berry-client-access-')
  const history = new History('retained', store, storage)
  let effects = 0
  const runtime = assembleControl({id: 'retained', clock, limits, history, identify: randomUUID,
    bindings: [{id: 'entry', body: null, executor: {release: async () => {}, execute: async ctx => {
      effects++; return {status: 'completed', value: ctx.input}
    }}}]})
  owners.defer(async () => {await runtime.close()})
  const grant = {scope: 'owner', entries: ['entry'], permissions: ['entry'], deadline: Date.now() + 60000}
  const client = runtime.connect(grant, async () => undefined)
  const input = {parts: ['retained result']}
  const options = {requestId: 'request', persist: true, permissions: ['entry'], sendTo: [] as string[]}
  const opening = client.startSession({binding: 'entry', input, ...options}, t.signal, {attach: true})
  // Preparation yields to the embedding. It can reuse both objects immediately.
  input.parts[0] = 'later input'
  options.requestId = 'next request'
  options.persist = false
  options.permissions.length = 0
  options.sendTo.push('later recipient')
  const admitted = await opening
  await admitted.attachment!.done
  const original = await client.readSession(admitted.sessionId)
  assert.deepEqual(original.call.outcome, {status: 'completed', value: {parts: ['retained result']}})
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const content = store.content.bind(store)
  const held = t.mock.method(store, 'content', async (...args: Parameters<typeof content>) => {
    const batch = await content(...args)
    entered.resolve()
    await release.promise
    return batch
  })
  try {
    const pending = client.readSession(admitted.sessionId)
    await entered.promise
    client.dispose()
    await assert.rejects(Promise.race([pending, setImmediate()]), /Execution client is detached/)
  } finally {release.resolve(); held.mock.restore()}
  await runtime.close()
  const successor = assembleControl({id: 'retained', clock, limits, history, identify: randomUUID, bindings: []})
  owners.defer(async () => {await successor.close()})
  const connected = successor.connect(grant)
  assert.deepEqual(await connected.readSession(admitted.sessionId), original)
  const receipt = await connected.startSession({binding: 'entry', input: {parts: ['retained result']}, requestId: 'request', persist: true, permissions: ['entry'], sendTo: []}, undefined, {attach: true})
  assert.equal(receipt.attachment, null)
  assert.deepEqual(receipt.receipt, admitted.receipt)
  assert.equal(effects, 1)
  assert.equal(successor.active, 0)
  assert.equal((await Array.fromAsync(await connected.streamSessionEvents(admitted.sessionId, {}, t.signal))).at(-1)?.type, 'outcome')
  assert.equal(successor.active, 0, 'Attachment cannot activate retained execution')
  assert.deepEqual(await connected.readSession(admitted.sessionId), original)
  await assert.rejects(successor.connect({...grant, scope: 'owner/child'}).readSession(admitted.sessionId), /delegated scope/)
  await successor.close()
  await store.close()
  // A stopped runtime's volume can be opened read-only. This catalog has no
  // engine, executors, credentials or live-session inventory to activate.
  const reader = await SQLiteStore.open(path, {...storage, readOnly: true})
  owners.defer(() => reader.close())
  const catalog = new SessionCatalog('retained', 'stopped-owner', new History('retained', reader, storage))
  assert.deepEqual(await catalog.read('owner', admitted.sessionId, t.signal), original)
  assert.deepEqual(await catalog.list('owner', {}, t.signal), {next: null, items: [{id: admitted.sessionId, persist: true,
    createdAt: original.call.createdAt, updatedAt: original.updatedAt, status: 'completed', revision: original.revision, generation: original.generation, binding: 'entry'}]})
  assert.deepEqual(await catalog.list('owner/child', {}, t.signal), {items: [], next: null})
})

test('a narrower host-selected entry grant preserves the original durable admission', {timeout: 60000}, async t => {
  const {store, owners} = await savedStore(t, 'berry-entry-grant-')
  const history = new History('grants', store, storage)
  const grant = {scope: 'owner', entries: ['entry'], permissions: ['entry', 'other'], deadline: Date.now() + 60000}
  const options = {id: 'grants', clock, limits, history, identify: randomUUID}
  const original = assembleControl({...options, bindings: [{id: 'entry', body: null, executor: {
    async execute(ctx) {return {status: 'completed', value: ctx.input}}, async release() {}
  }}]})
  owners.defer(async () => {await original.close()})
  const command = {binding: 'entry', input: 'same', requestId: 'once', persist: true}
  const admission = await original.connect(grant).startSession(command, t.signal, {attach: true})
  await admission.attachment!.done
  await original.close()
  const successor = assembleControl({...options, bindings: []})
  owners.defer(async () => {await successor.close()})
  const narrowed = successor.connect(grant, async () => ({permissions: ['entry']}))
  assert.deepEqual((await narrowed.startSession(command)).receipt, admission.receipt)
  await assert.rejects(narrowed.startSession({...command, input: 'changed'}), /different admission/)
  await assert.rejects(narrowed.startSession({...command, permissions: ['entry']}), /different admission/)
  const broader = successor.connect({...grant, permissions: [...grant.permissions, 'extra']},
    async () => ({permissions: [...grant.permissions, 'extra']}))
  await assert.rejects(broader.startSession(command), /different admission/)
  assert.equal(successor.active, 0)
})

test('a durable send reconciles an interrupted receipt lookup without delivering the input twice', {timeout: 60000}, async t => {
  const {store, owners} = await savedStore(t, 'berry-input-receipt-')
  let interrupted = false
  const history = new class extends History {
    override async receipt(...args: Parameters<History['receipt']>) {
      if (interrupted) {interrupted = false; throw new Error('Receipt read interrupted')}
      return super.receipt(...args)
    }
  }('receipt', store, storage)
  const seen: unknown[] = []
  const runtime = assembleControl({id: 'receipt', history, clock, limits, identify: randomUUID, bindings: [
    {id: 'receive', body: null, executor: {release: async () => {}, execute: async ctx => {
      const message = await ctx.io.read()
      if (!message.done) seen.push(message.value)
      return {status: 'completed', value: seen.length}
    }}},
  ]})
  owners.defer(async () => {await runtime.close()})
  const client = runtime.connect({scope: 'owner', entries: ['receive'], permissions: ['receive'], deadline: Date.now() + 60000})
  const admitted = await client.startSession({binding: 'receive', input: null, requestId: 'inbox', persist: true}, undefined, {attach: true})
  const input = {parts: ['accepted']}
  const sending = client.writeSessionInput(admitted.sessionId, {value: input, requestId: 'message'})
  input.parts[0] = 'later input'
  const original = await sending
  await admitted.attachment!.done
  interrupted = true
  assert.deepEqual(await client.writeSessionInput(admitted.sessionId, {value: {parts: ['accepted']}, requestId: 'message'}), original)
  await assert.rejects(client.writeSessionInput(admitted.sessionId, {value: 'different', requestId: 'message'}), /different input/)
  assert.deepEqual(seen, [{parts: ['accepted']}])
})

test('an input receipt retains the files captured with its message through acceptance', {timeout: 10000}, async t => {
  const file = await PreparedFile.capture((async function* () {yield Uint8Array.of(42)})(),
    {filename: 'input', mediaType: 'application/octet-stream'}, 32, t.signal)
  t.after(() => file.discard())
  const runtime = assembleControl({id: 'input', identify: randomUUID, clock, limits, bindings: [
    {id: 'entry', body: null, executor: {async release() {}, async execute(ctx) {
      const message = await ctx.io.read()
      assert.deepEqual(message, {done: false, value: file.part})
      const source = await ctx.content.open(file.content.ref, ctx.signal)
      assert.deepEqual(await ctx.io.read(), {done: true})
      return {status: 'completed', value: [...Buffer.concat(await Array.fromAsync(source.read(0, 1, ctx.signal)))]}
    }}},
  ]})
  t.after(() => runtime.close())
  const {attachment} = await runtime.start('entry', null, {id: 'upload', permissions: ['entry'], deadline: Date.now() + 9000})
  assert.ok(attachment)
  const files = [file], sending = attachment.send(file.part, 'input', files)
  files.length = 0
  const receipt = await sending
  assert.deepEqual(await attachment.send(file.part, 'input', [file]), receipt)
  await assert.rejects(attachment.send(file.part, 'input', []), /different input/)
  await attachment.endInput()
  assert.deepEqual((await attachment.done).thread.call.outcome, {status: 'completed', value: [42]})
})

test('an empty catalog validates its scope and accepts full-length names', async t => {
  const catalog = new SessionCatalog('\u001f'.repeat(512), '\u001e'.repeat(512))
  assert.deepEqual(await catalog.list('\u001d'.repeat(512), {}, t.signal), {items: [], next: null})
  await assert.rejects(catalog.list('', {}, t.signal), /Invalid storage name/)
})

test('History reopens positions and continues snapshots for a full-length escaped session name', async t => {
  const {store, owners} = await savedStore(t, 'berry-history-position-')
  const runtime = assembleControl({id: 'history', identify: randomUUID, clock, limits: {...limits, valueBytes: 4096},
    history: new History('history', store, storage), bindings: [{id: 'entry', body: null,
      executor: {async release() {}, async execute() {return {status: 'completed', value: 'done'}}}}]})
  owners.defer(async () => {await runtime.close()})
  const id = '\u001f'.repeat(512), scope = 'owner', deadline = Date.now() + 15000
  const accepted = await runtime.start('entry', null, {id, scope, deadline, persist: true, permissions: ['entry']})
  await accepted.attachment!.done
  const client = runtime.connect({scope, entries: [], permissions: [], deadline})
  const page = await client.history.readEntries(id, {limit: 1}, t.signal)
  assert.ok(page.next)
  const next = await client.history.readEntries(id, {cursor: page.next}, t.signal)
  assert.equal(next.revision, page.revision)
  const first = page.entries[0]!
  assert.deepEqual((await client.history.readEntries(id, {from: first.position, limit: 1}, t.signal)).entries, [first])
})

test('session status follows working descendants and the owner of their input', {timeout: 15000}, async t => {
  const {store, owners} = await savedStore(t, 'berry-session-status-')
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const executor: Executor = {async release() {}, async execute(ctx) {
    const continuation = {position: 'next', state: null}
    if (ctx.resumption?.operation === 'call') return ctx.resumption.outcome
    if (ctx.input === 'worker') {
      started.resolve()
      await release.promise
      return {continuation, wait: {operation: 'call', binding: 'io_read', input: {}}}
    }
    return {continuation, wait: {operation: 'call', binding: 'entry', input: 'worker',
      ...(ctx.input === 'public' && {io: {input: 'parent' as const}})}}
  }}
  const history = new History('activity', store, storage)
  const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, history, limits, clock,
    bindings: [{id: 'entry', imports: {entry: 'entry', io_read: 'io_read'}, body: null, executor}]})
  owners.defer(async () => {release.resolve(); await runtime.close()})
  const client = runtime.connect({scope: 'owner', deadline: Date.now() + 14000, entries: ['entry'], permissions: ['entry', 'io_read']})
  const {sessionId: saved} = await client.startSession({binding: 'entry', input: 'public', requestId: 'saved', persist: true})
  await started.promise
  assert.equal((await client.readSession(saved)).call.phase, 'waiting')
  assert.equal((await client.readSession(saved)).status, 'running')
  assert.deepEqual((await client.listSessions({status: 'running'}, t.signal)).items.map(item => item.id), [saved])
  const {sessionId: memory} = await client.startSession({binding: 'entry', input: 'private', requestId: 'memory'})
  release.resolve()
  await t.waitFor(async () => {
    assert.deepEqual((await client.listSessions({status: 'waiting-for-input'}, t.signal)).items.map(item => item.id), [saved])
    assert.deepEqual((await client.listSessions({status: 'waiting'}, t.signal)).items.map(item => item.id), [memory])
  })
  assert.equal((await client.readSession(memory)).status, 'waiting')
  await client.closeSessionInput(saved)
  await client.stopSession(memory)
})

test('one scoped cursor merges RAM and saved sessions, including ties and filtered pages', {timeout: 20000}, async t => {
  const {store, owners} = await savedStore(t, 'berry-catalog-')
  let time = 1000
  const runtime = assembleControl({id: 'catalog', identify: randomUUID, clock: {...clock, now: () => time}, limits,
    history: new History('catalog', store, storage), bindings: [{id: 'hold', body: null,
      executor: {release: async () => {}, async execute(ctx) {
        if (!ctx.resumption) return {continuation: {position: 'reply', state: null}, wait: {operation: 'io.read'}}
        return {status: 'completed', value: null}
      }}}]})
  owners.defer(async () => {await runtime.close()})
  const grant = {scope: 'owner', deadline: 61000, entries: ['hold'], permissions: ['hold']}
  const client = runtime.connect(grant), peer = runtime.connect({...grant, scope: 'peer'})
  const older = await client.startSession({binding: 'hold', input: null, requestId: 'z', persist: true}, undefined, {attach: true})
  time++
  // An embedding can admit the full storage name. This row must still fit
  // the cursor when it sorts first and the client requests the next page.
  const saved = await runtime.start('hold', null, {id: 'z\\'.repeat(256), persist: true,
    scope: grant.scope, deadline: grant.deadline, permissions: grant.permissions})
  const memory = await client.startSession({binding: 'hold', input: null, requestId: 'a'}, undefined, {attach: true})
  await assert.rejects(client.listSessions({idPrefix: '\0'}, t.signal), /Invalid session ID prefix/)
  for (const {sessionId: id} of [memory, older, saved]) {
    const idPrefix = id.slice(0, 16)
    const selected = await client.listSessions({idPrefix, limit: 1}, t.signal)
    assert.deepEqual(selected.items.map(row => row.id), [id])
    assert.deepEqual(await peer.listSessions({idPrefix}, t.signal), {items: [], next: null})
  }
  const first = await client.listSessions({limit: 1, since: time}, t.signal)
  const tied = [memory.sessionId, saved.sessionId].sort().reverse()
  assert.deepEqual(first.items.map(row => row.id), tied.slice(0, 1))
  const cursor = first.next!
  assert.ok(cursor)
  const bound = await client.listSessions({bindings: ['hold', 'absent'], since: time, limit: 1}, t.signal)
  assert.deepEqual(bound.items, first.items)
  assert.ok(bound.next)
  assert.deepEqual((await client.listSessions({bindings: ['absent', 'hold'], since: time, after: bound.next}, t.signal)).items.map(row => row.id), tied.slice(1))
  await assert.rejects(client.listSessions({bindings: ['hold'], since: time, after: bound.next}, t.signal), /cursor/)
  await assert.rejects(peer.listSessions({after: cursor, since: time}, t.signal), /cursor/)
  await assert.rejects(client.listSessions({after: cursor, since: time, idPrefix: 'sha256:'}, t.signal), /cursor/)
  await assert.rejects(client.listSessions({after: cursor, status: 'running', since: time}, t.signal), /cursor/)
  await assert.rejects(client.listSessions({after: cursor}, t.signal), /cursor/)
  assert.deepEqual((await client.listSessions({after: cursor, since: time}, t.signal)).items.map(row => row.id), tied.slice(1))
  await assert.rejects(client.listSessions({after: cursor, since: time, sort: 'updated'}, t.signal), /cursor/)
  // Admission returns before execution parks. Finish the initial activity at
  // this instant so only the saved session changes at the next clock tick.
  for (const {sessionId: id} of [older, saved, memory]) {
    await t.waitFor(async () => assert.equal((await client.readSession(id)).status, 'waiting-for-input'), {timeout: 5000})
  }
  time += 10
  await client.closeSessionInput(saved.sessionId)
  await saved.attachment!.done
  const byActivity = await client.listSessions({sort: 'updated', limit: 1}, t.signal)
  assert.equal(byActivity.items[0]?.id, saved.sessionId)
  assert.equal(byActivity.items[0]?.updatedAt, time)
  assert.equal((await client.readSession(saved.sessionId)).updatedAt, time)
  assert.ok(byActivity.next)
  const remaining = await client.listSessions({sort: 'updated', after: byActivity.next}, t.signal)
  assert.deepEqual(new Set(remaining.items.map(row => row.id)), new Set([memory.sessionId, older.sessionId]))
  const completed = await client.listSessions({status: 'completed'}, t.signal)
  assert.deepEqual(completed.items.map(row => row.id), [saved.sessionId])
  assert.deepEqual((await client.listSessions({status: 'waiting-for-input'}, t.signal)).items.map(row => row.id), [memory.sessionId, older.sessionId])
  await client.closeSessionInput(memory.sessionId)
  assert.equal((await client.readSession(older.sessionId)).title, undefined)
  await assert.rejects(peer.renameSession(older.sessionId, 'Foreign title'), /delegated scope/)
  await client.writeSessionInput(older.sessionId, {value: 'First\n   task', requestId: 'title-input'})
  await Promise.all([memory.attachment!.done, older.attachment!.done])
  assert.equal((await client.readSession(older.sessionId)).title, 'First task')
})

test('ephemeral progress skips History reads and externalized activity values retain bounded metadata', {timeout: 15000}, async t => {
  const storeConfig = {...storage, valueBytes: 256 * 1024}
  const {store, owners} = await savedStore(t, 'berry-obs-ephemeral-', storeConfig)
  const bigLimits = {...limits, valueBytes: 32 * 1024}
  const history = new History('obs-ephemeral', store, storeConfig)
  const release = Promise.withResolvers<void>()
  const childReady = Promise.withResolvers<void>()
  const hugeIn = {path: 'big.txt', content: 'A'.repeat(20000) + '\nEND_IN'}
  const hugeOut = {exitCode: 0, stdout: 'B'.repeat(20000) + '\nEND_OUT', stderr: ''}
  const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, history, limits: bigLimits, clock, bindings: [
    {id: 'entry', imports: {worker: 'worker'}, body: null, executor: {release: async () => {}, async execute(ctx) {
      if (!ctx.resumption) return {continuation: {position: 'done', state: null}, wait: {operation: 'call', binding: 'worker', input: hugeIn}}
      return {status: 'completed', value: 'ok'}
    }}},
    {id: 'worker', body: null, executor: {release: async () => {}, async execute(ctx) {
      childReady.resolve()
      await release.promise
      for (let i = 0; i < 20; i++) {
        ctx.progress?.({phase: 'running', bytes: i * 100, detail: 'step-' + i})
        await new Promise(resolve => setTimeout(resolve, 2))
      }
      return {status: 'completed', value: hugeOut}
    }}},
  ]})
  owners.defer(async () => {release.resolve(); await runtime.close()})
  const client = runtime.connect({scope: 'owner', deadline: Date.now() + 14000, entries: ['entry'], permissions: ['entry', 'worker']})
  const started = await client.startSession({binding: 'entry', input: null, requestId: 'big', persist: true}, undefined, {attach: true})
  await childReady.promise

  let eventReads = 0
  const origEvents = store.events.bind(store)
  t.mock.method(store, 'events', async (...args: Parameters<typeof origEvents>) => {
    eventReads++
    return origEvents(...args)
  })

  const stream = await client.streamSessionEvents(started.sessionId, {}, t.signal)
  let progressCount = 0
  let startedActivity: {input?: unknown} | undefined
  let finishedActivity: {outcome?: {status: string; value: unknown}} | undefined
  let readsBeforeProgress = 0
  let readsAfterProgress = 0
  for await (const event of stream) {
    if (event.type === 'activity' && event.value.binding === 'worker' && event.value.phase === 'started') {
      startedActivity = event.value
      readsBeforeProgress = eventReads
      release.resolve()
    } else if (event.type === 'progress') {
      progressCount++
      readsAfterProgress = eventReads
    } else if (event.type === 'activity' && event.value.binding === 'worker' && event.value.phase === 'finished') {
      finishedActivity = event.value
    }
  }
  assert.ok(progressCount >= 1, 'Expected ephemeral progress events to stream')
  assert.equal(readsAfterProgress, readsBeforeProgress, 'Ephemeral progress events must not reopen HistorySnapshot')
  const actIn = startedActivity?.input as {path?: string; content?: string} | undefined
  assert.equal(actIn?.path, 'big.txt', 'Externalized ($ref) activity input must retain metadata')
  assert.ok(actIn?.content?.endsWith('END_IN') && actIn.content.length < 5000, 'Externalized input string must be bounded with tail preserved')
  const actOut = finishedActivity?.outcome?.value as {exitCode?: number; stdout?: string} | undefined
  assert.equal(actOut?.exitCode, 0, 'Externalized ($ref) activity outcome must retain exitCode')
  assert.ok(actOut?.stdout?.endsWith('END_OUT') && actOut.stdout.length < 5000, 'Externalized outcome stdout must be bounded with tail preserved')
})

test('activity durations replay from committed clocks, telemetry carries status, and interrupt without callId is race-free', {timeout: 15000}, async t => {
  const storeConfig = {...storage, entries: 64}
  const {store, owners} = await savedStore(t, 'berry-kernel-invariants-', storeConfig)
  let nowMs = 10000
  const simClock = {now: () => nowMs, wait: (ms: number, signal: AbortSignal) => delay(ms, undefined, {signal})}
  const history = new History('kernel-invariants', store, storeConfig)
  const workerStarted = Promise.withResolvers<void>()
  const runtime = assembleControl({id: history.runtimeId, identify: randomUUID, history, limits: {...limits, calls: 8}, clock: simClock, bindings: [
    {id: 'entry', imports: {work: 'work', slow: 'slow', io_read: 'io_read'}, body: null, executor: {release: async () => {}, async execute(ctx) {
      if (!ctx.resumption) return {continuation: {position: 'work', state: null}, wait: {operation: 'call', binding: 'work', input: 'step1'}}
      if (ctx.continuation?.position === 'work') return {continuation: {position: 'read', state: null}, wait: {operation: 'call.start', binding: 'io_read', input: {}}}
      if (ctx.continuation?.position === 'read' && ctx.resumption.operation === 'call.start') {
        const readId = ctx.resumption.id
        return {continuation: {position: 'start-slow', state: readId}, wait: {operation: 'call.start', binding: 'slow', input: null}}
      }
      if (ctx.continuation?.position === 'start-slow' && ctx.resumption.operation === 'call.start') {
        return {continuation: {position: 'wait-slow', state: ctx.continuation.state}, wait: {operation: 'call.wait', calls: [{id: ctx.resumption.id}]}}
      }
      if (ctx.continuation?.position === 'wait-slow' && ctx.resumption.operation === 'call.wait') {
        const readId = ctx.continuation.state as string
        return {continuation: {position: 'idle', state: ctx.resumption.outcome.status}, wait: {operation: 'call.wait', calls: [{id: readId}]}}
      }
      if (ctx.continuation?.position === 'idle') {
        return {status: 'completed', value: ctx.continuation.state}
      }
      return {status: 'completed', value: 'done'}
    }}},
    {id: 'work', body: null, executor: {release: async () => {}, async execute() {nowMs += 425; return {status: 'completed', value: 'worked'}}}},
    {id: 'slow', body: null, executor: {release: async () => {}, async execute(ctx) {
      workerStarted.resolve()
      await new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => resolve(), {once: true}))
      return {status: 'cancelled', value: null}
    }}},
  ]})
  owners.defer(async () => {await runtime.close()})
  const client = runtime.connect({scope: 'owner', deadline: nowMs + 60000, entries: ['entry'], permissions: ['entry', 'work', 'slow', 'io_read']})
  const started = await client.startSession({binding: 'entry', input: null, requestId: 'inv', persist: true}, undefined, {attach: true})
  const liveStatuses: string[] = []
  let liveDuration: number | undefined
  const live = (async () => {
    for await (const ev of await client.streamSessionEvents(started.sessionId, {}, t.signal)) {
      if (ev.type === 'telemetry') liveStatuses.push(ev.value.status)
      if (ev.type === 'activity' && ev.value.binding === 'work' && ev.value.phase === 'finished') liveDuration = ev.value.durationMs
    }
  })()
  await workerStarted.promise
  // Interrupt without specifying callId cancels active non-io_read background child cleanly.
  await client.stopCurrentChildCall(started.sessionId)
  await t.waitFor(async () => assert.equal((await client.readSession(started.sessionId)).status, 'waiting-for-input'), {timeout: 5000})
  // Idempotent no-op while session is idle (waiting-for-input) when callId is omitted; stale explicit callId still refuses.
  await client.stopCurrentChildCall(started.sessionId)
  await assert.rejects(client.stopCurrentChildCall(started.sessionId, started.sessionId + '/call/99'), /no longer the current work/)
  await client.closeSessionInput(started.sessionId)
  await live
  assert.equal((await started.attachment!.done).thread.call.outcome?.value, 'cancelled')
  assert.equal(liveDuration, 425, 'Live activity durationMs must use committed runtime clock')
  assert.ok(liveStatuses.includes('running') && liveStatuses.includes('waiting-for-input'), 'Telemetry must report authoritative status transitions')

  // Replay from History produces identical clock-authoritative startedAt and durationMs.
  nowMs += 99999
  let replayStart: number | undefined
  let workPosition: string | undefined
  let replayDuration: number | undefined
  for await (const ev of await client.streamSessionEvents(started.sessionId, {}, t.signal)) {
    if (ev.type === 'activity' && ev.value.binding === 'work' && ev.value.phase === 'started') {
      replayStart = ev.value.startedAt
      workPosition = ev.position
    }
    if (ev.type === 'activity' && ev.value.binding === 'work' && ev.value.phase === 'finished') replayDuration = ev.value.durationMs
  }
  assert.equal(replayStart, 10000)
  assert.ok(workPosition)
  const suffix = await Array.fromAsync(await client.streamSessionEvents(started.sessionId, {after: workPosition}, t.signal))
  assert.ok(suffix.some(ev => ev.type === 'activity' && ev.value.binding === 'work' && ev.value.phase === 'finished' && ev.value.durationMs === liveDuration))
  assert.equal(replayDuration, 425, 'Replayed activity durationMs must stay exact regardless of client wall clock')
})
