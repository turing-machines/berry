import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {runCli, selectRuntime} from './fixtures/cli-process.ts'
import {runHost} from './fixtures/run-host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {ApiError as CurrentApiError, Berry as CurrentBerry} from '../sdk/node/index.ts'
import {nextPortEvent} from './fixtures/port-event.ts'
import {pythonExecutable} from '../adapters/runners/python.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {Listener} from '../server/listener.ts'
import {serveEvents} from '../server/events.ts'
import {HistoryExpired} from '../runtime/history/history-expired.ts'
import {History} from '../runtime/history/history.ts'
import {pathToFileURL} from 'node:url'
import {matchRoute, routes} from '../server/routes.ts'
import pythonRoutes from '../sdk/python/berry/routes.json' with {type: 'json'}
import layout from '../sdk/python/berry/observations.json' with {type: 'json'}
import {observationLayout} from '../scripts/sdk-observations.ts'

// The identical network journey also runs against the installed public package.
const {ApiError, Berry}: typeof import('../sdk/node/index.ts') = process.env.BERRY_SDK_MODULE
  ? await import(pathToFileURL(process.env.BERRY_SDK_MODULE).href) : await import('../sdk/node/index.ts')

test('both SDKs reject incompatible session observations and incomplete History records over HTTP', async t => {
  assert.deepEqual(pythonRoutes, routes, 'Regenerate the Python routes with scripts/sdk-observations.ts --write')
  assert.deepEqual(layout, observationLayout(), 'Regenerate sdk/python/berry/observations.json from the runtime schemas')
  const listener = new Listener(async (request, response) => {
    const route = matchRoute(request.method!, request.url!)!
    const id = route.session
    const state = {id, status: id === 'status' ? 'wrong' : 'completed', revision: id === 'revision' ? 0 : 1,
      generation: id === 'generation' ? -1 : 0, createdAt: 0, updatedAt: null, persist: true, call: {id: 'root', createdAt: 0}}
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(route.id === 'readSession' ? state :
      {session: id, revision: 1, next: null, entries: [{position: 'one', thread: 'thread', call: 'root', type: 'io.output'}]}))
  })
  const url = await listener.listen()
  const client = new Berry({url, token: 'test'})
  try {
    for (const id of ['status', 'revision', 'generation']) await assert.rejects(client.readSession(id, t.signal), /Invalid session observation/)
    await assert.rejects(client.history.readEntries('missing-content', {}, t.signal), /Invalid history page/)
    await promisify(execFile)(pythonExecutable(), ['-c', `from berry import Berry
import sys
api = Berry(url=sys.argv[1], token="test")
for read, key in [(api.read_session, "status"), (api.read_session, "revision"), (api.read_session, "generation"), (api.history.read_entries, "missing-content")]:
    try:
        read(key)
    except ValueError:
        continue
    raise AssertionError("Accepted incompatible observation: " + key)
`, url], {signal: t.signal, timeout: 8000, env: {...process.env, PYTHONPATH: process.env.BERRY_PYTHON_SDK ?? resolve('sdk/python')}})
  } finally {client.dispose(); await listener.close()}
})

test('browser requests send only the runtime bearer without ambient cookies', async t => {
  const url = 'https://runtime.example/api'
  const browser = new Berry({url, token: 'view-token'}, 1024, async (address, init) => {
    assert.equal(address, url + '/sessions/list')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer view-token')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.redirect, 'error')
    return Response.json({items: [], next: null})
  })
  t.after(() => browser.dispose())
  assert.deepEqual(await browser.listSessions({}, t.signal), {items: [], next: null})
  assert.throws(() => new Berry({url, token: ''}), /bearer token/)
})

test('the network client can reattach, send and replay admission without restarting a session', {timeout: 15000}, async t => {
  const listening = Promise.withResolvers<string>()
  const stop = new AbortController()
  const deadline = Date.now() + 12000
  let calls = 0
  const allowRead = Promise.withResolvers<void>()
  t.after(() => allowRead.resolve())
  const running = runHost({
    extensions: [], requestBytes: 65536,
    authenticate: token => ['owner', 'peer'].includes(token) ? {scope: token, entries: ['echo'], permissions: ['echo'], deadline} : undefined,
    configure: () => ({id: 'net/@east', identify: randomUUID, clock: new SystemClock(),
      limits: {sessions: 4, calls: 4, dispatches: 2, receipts: 16, cleanupMs: 1000, valueBytes: 65536, io: {messages: 4, bytes: 4096}},
      bindings: [{id: 'echo', input: {type: 'string'}, body: null, executor: {release: async () => {}, execute: async ctx => {
        calls++
        await ctx.io.write(ctx.input)
        await allowRead.promise
        for (;;) {
          const message = await ctx.io.read()
          if (message.done) return {status: 'completed', value: ctx.input}
          await ctx.io.write(message.value)
        }
      }}}],
    }),
  }, stop.signal, listening.resolve)
  t.after(async () => {stop.abort(); await running})
  const url = await Promise.race([listening.promise, running.then(() => {throw new Error('Host closed before listening')})])
  const owner = new Berry({url, token: 'owner'}), peer = new Berry({url, token: 'peer'})
  const resumed = new Berry({url, token: 'owner'})
  // The selected released client sends and observes output. A current client
  // opts into input observation on that same session.
  const observer = new CurrentBerry({url, token: 'owner'})
  t.after(() => {owner.dispose(); peer.dispose(); resumed.dispose(); observer.dispose()})
  const signal = AbortSignal.timeout(10000)
  const malformed = {binding: 'echo', input: 'valid', requestId: 'bad-shape', extra: true}
  const refused = (error: unknown) => error instanceof CurrentApiError && error.problem.status === 400 && error.problem.reason === 'INVALID'
  await assert.rejects(observer.startSession(malformed, signal), refused)
  await assert.rejects(observer.startSession(malformed, signal, {stream: true}).next(), refused)
  await assert.rejects(new Berry({url, token: 'unknown'}).startSession({binding: 'echo', input: null, requestId: 'x'}, signal),
    (error: unknown) => error instanceof ApiError && error.problem.status === 401)
  const invalid = (error: unknown) => error instanceof ApiError && error.problem.status === 400 && error.problem.reason === 'INVALID_CALL_INPUT'
  await assert.rejects(owner.startSession({binding: 'echo', input: null, requestId: 'job/one'}, signal), invalid)
  await assert.rejects(owner.startSession({binding: 'echo', input: null, requestId: 'job/one'}, signal, {stream: true}).next(), invalid)
  assert.deepEqual((await owner.listSessions({}, signal)).items, [])
  assert.equal(calls, 0)

  const stream = owner.startSession({binding: 'echo', input: 'first', requestId: 'job/one'}, signal, {stream: true})
  const [first, other] = await Promise.all([nextPortEvent(stream), peer.startSession({binding: 'echo', input: 'second', requestId: 'job/one'}, signal)])
  assert.ok(!first.done && first.value.type === 'admitted')
  const admission = first.value.value
  assert.notEqual(admission.sessionId, other.sessionId)
  const initial = (await nextPortEvent(stream)).value
  assert.ok(initial?.type === 'output' && initial.value === 'first' && initial.position)
  const detached = assert.rejects(nextPortEvent(stream), {name: 'AbortError'})
  owner.dispose()
  await detached

  assert.equal((await resumed.readSession(admission.sessionId, signal)).call.outcome, null)
  assert.deepEqual((await resumed.listSessions({}, signal)).items.map(row => row.id), [admission.sessionId])
  assert.deepEqual((await peer.listSessions({persist: false}, signal)).items.map(row => row.id), [other.sessionId])
  assert.deepEqual(await peer.listSessions({persist: true}, signal), {items: [], next: null})
  await assert.rejects(peer.writeSessionInput(admission.sessionId, {value: 'foreign', requestId: 'm'}, signal),
    (error: unknown) => error instanceof ApiError && error.problem.status === 403 && /delegated scope/i.test(error.problem.message ?? ''))
  await assert.rejects(resumed.readSession('nonexistent-id]', signal),
    (error: unknown) => error instanceof ApiError && error.problem.status === 404 && error.problem.reason === 'SESSION_NOT_FOUND'
      && /was not found on this runtime/i.test(error.problem.message ?? ''))
  assert.deepEqual(await resumed.startSession({binding: 'echo', input: 'first', requestId: 'job/one'}, signal), admission)
  // An unversioned HTTP caller keeps the published response shape even when
  // newer SDKs can understand additional informational fields.
  const raw = await fetch(url + '/sessions', {method: 'POST', signal,
    headers: {authorization: 'Bearer owner', 'content-type': 'application/json'},
    body: JSON.stringify({binding: 'echo', input: 'first', requestId: 'job/one'})})
  assert.equal(raw.status, 202)
  const {request, revision, input} = admission.receipt
  assert.deepEqual(await raw.json(), {sessionId: admission.sessionId, receipt: {request, revision, input}})
  await assert.rejects(resumed.startSession({binding: 'echo', input: 'changed', requestId: 'job/one'}, signal),
    (error: unknown) => error instanceof ApiError && error.problem.status === 409)
  const chat = observer.streamSessionEvents(admission.sessionId, {after: initial.position, includeInput: true}, signal)
  const visible = nextPortEvent(chat)
  const receipt = await resumed.writeSessionInput(admission.sessionId, {value: 'accepted', requestId: 'm'}, signal)
  assert.deepEqual(await resumed.writeSessionInput(admission.sessionId, {value: 'accepted', requestId: 'm'}, signal), receipt)
  const accepted = (await visible).value
  assert.ok(accepted?.type === 'input' && accepted.value === 'accepted' && accepted.position)
  const tail = observer.streamSessionEvents(admission.sessionId, {tail: 2, includeInput: true}, signal)
  assert.deepEqual((await nextPortEvent(tail)).value, {...initial, more: true})
  await chat.return(undefined)
  const chatResume = observer.streamSessionEvents(admission.sessionId, {after: accepted.position, includeInput: true}, signal)
  allowRead.resolve()
  const following = resumed.streamSessionEvents(admission.sessionId, {after: accepted.position}, signal)
  const next = (await nextPortEvent(following)).value
  assert.ok(next?.type === 'output' && next.value === 'accepted' && next.position !== initial.position)
  assert.deepEqual((await nextPortEvent(tail)).value, {...accepted, more: false})
  assert.deepEqual((await nextPortEvent(tail)).value, next)
  await tail.return(undefined)
  assert.deepEqual((await nextPortEvent(chatResume)).value, next)
  await chatResume.return(undefined)
  const independent = resumed.streamSessionEvents(admission.sessionId, {}, signal)
  assert.deepEqual((await nextPortEvent(independent)).value, initial)
  assert.deepEqual((await nextPortEvent(independent)).value, next)
  await independent.return(undefined)
  await resumed.closeSessionInput(admission.sessionId, signal)
  assert.deepEqual((await Array.fromAsync(following)).filter(e => !['activity', 'progress', 'telemetry'].includes(e.type)),
    [{type: 'outcome', value: {status: 'completed', value: 'first'}}])

  const second = peer.streamSessionEvents(other.sessionId, {}, signal)
  const otherOutput = (await nextPortEvent(second)).value
  assert.ok(otherOutput?.type === 'output' && otherOutput.value === 'second' && otherOutput.position)
  await peer.stopSession(other.sessionId, signal)
  const terminal = await nextPortEvent(second)
  assert.ok(!terminal.done && terminal.value.type === 'outcome')
  // The dispatched body exited its native wait without confirming an outcome.
  // Cancelling the session must preserve that uncertainty across HTTP.
  assert.equal(terminal.value.value.status, 'unknown')
  await second.return(undefined)
  assert.deepEqual((await Array.fromAsync(resumed.startSession({binding: 'echo', input: 'first', requestId: 'job/one'}, signal, {stream: true}))).filter(e => !['activity', 'progress', 'telemetry'].includes(e.type)),
    [{type: 'admitted', value: admission}, {type: 'detached', value: null}])
  assert.equal(calls, 2)
  const {stdout} = await promisify(execFile)(pythonExecutable(), [process.env.BERRY_PYTHON_CLIENT ?? 'tests/fixtures/sdk-client.py', url], {
    timeout: 8000, signal, env: {...process.env, PYTHONPATH: process.env.BERRY_PYTHON_SDK ?? resolve('sdk/python')},
  })
  assert.deepEqual(JSON.parse(stdout), {status: 'completed', value: 'Python'})
  assert.equal(calls, 3, 'Replaying the Python request must return the original receipt')

  const launch = await observer.startSession({binding: 'echo', input: 'terminal'}, signal, {ports: 'both'})
  const application = new CurrentBerry(launch.connection)
  t.after(() => application.dispose())
  const denied = (error: unknown) => typeof error === 'object' && error !== null && 'problem' in error
    && (error.problem as {status: number}).status === 403
  await assert.rejects(application.listSessions({}, signal), denied)
  await assert.rejects(application.stopSession(launch.sessionId, signal), denied)
  await assert.rejects(application.writeSessionInput(other.sessionId, {value: 'foreign', requestId: 'write'}, signal), denied)
  await application.writeSessionInput(launch.sessionId, {value: 'direct'}, signal)
  await promisify(execFile)(pythonExecutable(), ['-c', `from berry import Berry
import sys
client = Berry(url=sys.argv[1], token=sys.argv[2])
client.write_session_input(sys.argv[3], {"value": "direct"})`, launch.connection.url, launch.connection.token, launch.sessionId],
    {signal, timeout: 8000, env: {...process.env, PYTHONPATH: resolve('sdk/python')}})
  await observer.closeSessionInput(launch.sessionId, signal)
  // Wait for the volatile session to leave the catalog before the UI attaches.
  while ((await observer.listSessions({persist: false}, signal)).items.some(item => item.id === launch.sessionId))
    await new Promise(resolve => setTimeout(resolve, 5))
  const events = await Array.fromAsync(application.streamSessionEvents(launch.sessionId, {includeInput: true}, signal))
  assert.deepEqual(events.filter(event => event.type === 'input').map(event => event.value), ['terminal', 'direct', 'direct'])
  assert.deepEqual(events.filter(event => event.type === 'output').map(event => event.value), ['terminal', 'direct', 'direct'])
  assert.deepEqual(events.at(-1), {type: 'outcome', value: {status: 'completed', value: 'terminal'}})
  await assert.rejects(application.writeSessionInput(launch.sessionId, {value: 'after detach', requestId: 'closed'}, signal))

})

test('a replay reports both expired history and an internal error after the first output', {timeout: 10000}, async t => {
  async function* output(id: string) {
    yield {type: 'output' as const, position: 'first', value: 'accepted'}
    throw id.includes('expired') ? new HistoryExpired() : new Error('private diagnostic')
  }
  const listener = new Listener((request, response) => serveEvents(response, output(request.url!), t.signal))
  const client = new Berry({url: await listener.listen(), token: 'observer'})
  try {
    for (const [session, status, reason] of [['expired', 410, 'HISTORY_EXPIRED'], ['broken', 500, 'INTERNAL']] as const) {
      const replay = client.streamSessionEvents(session, {}, t.signal)
      assert.deepEqual((await replay.next()).value, {type: 'output', position: 'first', value: 'accepted'})
      await assert.rejects(replay.next(), (error: unknown) => error instanceof ApiError
        && error.problem.status === status && error.problem.reason === reason && !!error.problem.requestId && !error.message.includes('private'))
    }
  } finally {client.dispose(); await listener.close()}
})

test('a lost response body is a connection failure for both JSON and streaming admission', async t => {
  const client = new Berry({url: 'https://runtime.example', token: 'owner'}, 4096, async (_url, init) => {
    const body = new ReadableStream({pull(stream) {stream.error(new TypeError('connection terminated'))}})
    return new Response(body, {headers: {'content-type': new Headers(init?.headers).get('accept')!}})
  })
  t.after(() => client.dispose())
  const lost = (error: unknown) => error instanceof ApiError && error.problem.domain === 'transport' && error.problem.destination === 'runtime'
  await assert.rejects(client.startSession({binding: 'echo', input: 'hello', requestId: 'one'}, t.signal), lost)
  await assert.rejects(client.startSession({binding: 'echo', input: 'hello', requestId: 'two'}, t.signal, {stream: true}).next(), lost)
})

test('a call limit refusal reaches the session and CLI with its original counts and remedy', {timeout: 30000}, async t => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-call-limit-'))
  const storage = {entries: 64, valueBytes: 65536, pending: 8, timeoutMs: 25000}
  const db = await SQLiteStore.open(join(directory.path, 'state.db'), storage)
  const stop = new AbortController(), ready = Promise.withResolvers<string>()
  const running = runHost({extensions: [], requestBytes: 4096,
    authenticate: token => token === 'reader' ? {scope: 'test', entries: ['entry'], permissions: ['entry'], deadline: Date.now() + 30000} : undefined,
    configure: () => ({id: 'diagnostics', clock: new SystemClock(), identify: randomUUID, history: new History('diagnostics', db, storage),
      limits: {sessions: 1, calls: 1, dispatches: 1, receipts: 8, cleanupMs: 1000, valueBytes: 4096, io: {messages: 2, bytes: 1024}},
      bindings: [{id: 'entry', body: null, imports: {entry: 'entry'}, executor: {release: async () => {}, execute: async () => ({
        continuation: {position: 'child', state: null}, wait: {operation: 'call', binding: 'entry', input: null},
      })}}]})}, stop.signal, ready.resolve)
  try {
    const url = await Promise.race([ready.promise, running.then(() => {throw new Error('Host closed before listening')})])
    const client = new Berry({url, token: 'reader'})
    t.after(() => client.dispose())
    const events = await Array.fromAsync(client.startSession({binding: 'entry', input: null, persist: true, requestId: 'limit'}, t.signal, {stream: true}))
    const admitted = events[0]
    assert.ok(admitted?.type === 'admitted')
    const id = admitted.value.sessionId
    const state = await client.readSession(id, t.signal)
    assert.equal(state.status, 'failed')
    assert.match(state.call.error!, /session startup: 1 of 1 calls used or reserved, 1 more requested.*Split the task/)
    const env = {BERRY_CONFIG_DIR: directory.path, BERRY_SERVER_TOKEN: 'reader'}
    await selectRuntime(env, url)
    const cli = await runCli(['session', 'read', id], env, {signal: t.signal})
    assert.equal(cli.code, 0, cli.errors)
    assert.ok(cli.output.includes('Reason   ' + state.call.error))
    assert.match(cli.output, /Inspect  berry history entries/)
  } finally {stop.abort(); try {await running} finally {await db.close()}}
})

test('a lost admission response can be resolved after reopening storage on another listener', {timeout: 60000}, async t => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-http-durable-'))
  // Join the hosts and close SQLite before removing its directory on Windows.
  await using hosts = new AsyncDisposableStack()
  const file = join(directory.path, 'state.db')
  const storage = {entries: 64, valueBytes: 65536, pending: 8, timeoutMs: 25000}
  const limits = {sessions: 2, calls: 4, dispatches: 1, receipts: 8, cleanupMs: 1000, valueBytes: 4096, io: {messages: 2, bytes: 1024}}
  const signal = t.signal
  const grant = {scope: 'original', entries: ['entry'], permissions: ['entry'], deadline: Date.now() + 60000}
  let calls = 0
  const open = async (first: boolean) => {
    const stop = new AbortController()
    const db = await SQLiteStore.open(file, storage)
    const ready = Promise.withResolvers<string>()
    const running = runHost({extensions: [], requestBytes: 4096, authenticate: token => token === 'owner' ? {...grant, deleteSessions: true} : token === 'reader' ? grant : undefined,
      configure: () => ({id: 'persist', clock: new SystemClock(), limits, identify: randomUUID, history: new History('persist', db, storage),
        bindings: first ? [{id: 'entry', body: null, executor: {release: async () => {}, execute: async ctx => {
          calls++
          await ctx.io.write('same')
          await ctx.io.write('same')
          return {status: 'completed', value: ctx.input}
        }}}] : []}),
    }, stop.signal, ready.resolve)
    const closed = running.finally(() => db.close())
    const close = () => {stop.abort(); return closed}
    hosts.defer(close)
    const url = await Promise.race([ready.promise, closed.then(() => {throw new Error('Host closed before listening')})])
    return {url, db, close}
  }
  const first = await open(true)
  const request = {requestId: 'job', persist: true}
  // The runtime finishes the accepted call. Its response never reaches this client.
  const lost = new Berry({url: first.url, token: 'owner'}, storage.valueBytes, async (url, init) => {
    const response = await fetch(url, init)
    assert.equal(response.status, 200)
    await response.arrayBuffer()
    throw new TypeError('Connection lost')
  })
  await assert.rejects(Array.fromAsync(lost.startSession({binding: 'entry', input: 17, ...request}, signal, {stream: true})),
    (error: unknown) => error instanceof ApiError && error.problem.domain === 'transport')
  await first.close()
  const second = await open(false)
  const client = new Berry({url: second.url, token: 'owner'})
  const resolved = await client.startSession({binding: 'entry', input: 17, ...request}, signal)
  assert.deepEqual(await client.startSession({binding: 'entry', input: 17, ...request}, signal), resolved)
  // Admission is retained even if the History page for the output stream
  // expires before observation can open.
  const pages = t.mock.method(second.db, 'events', () => {throw new HistoryExpired()})
  try {
    const stream = client.startSession({binding: 'entry', input: 17, ...request}, signal, {stream: true})
    assert.deepEqual((await stream.next()).value, {type: 'admitted', value: resolved})
    await assert.rejects(stream.next(), (e: unknown) => e instanceof ApiError && e.problem.reason === 'HISTORY_EXPIRED')
  } finally {pages.mock.restore()}
  const state = await client.readSession(resolved.sessionId, signal)
  assert.equal(state.persist, true)
  assert.deepEqual(state.call.outcome, {status: 'completed', value: 17})
  const events = await Array.fromAsync(client.streamSessionEvents(resolved.sessionId, {}, signal))
  const [one, two, terminal] = events
  assert.ok(one?.type === 'output' && one.position && two?.type === 'output' && two.position)
  assert.equal(one.value, 'same')
  assert.equal(two.value, 'same')
  assert.notEqual(one.position, two.position)
  assert.deepEqual(terminal, {type: 'outcome', value: state.call.outcome})
  assert.deepEqual(await Array.fromAsync(client.streamSessionEvents(resolved.sessionId, {after: one.position}, signal)), [two, terminal])
  const env = {BERRY_CONFIG_DIR: directory.path, BERRY_SERVER_TOKEN: 'owner'}
  await selectRuntime(env, second.url)
  const cli = (...args: string[]) => runCli(['session', ...args, '--json'], env, {signal})
  const replay = await cli('events', resolved.sessionId, '--after', one.position)
  assert.equal(replay.code, 0, replay.errors)
  assert.deepEqual(replay.output.trim().split('\n').map(line => JSON.parse(line)), [two, terminal])
  const history = await client.history.readEntries(resolved.sessionId, {}, signal)
  const [input] = await Array.fromAsync(client.streamSessionEvents(resolved.sessionId, {includeInput: true}, signal))
  assert.ok(input?.type === 'input' && input.value === 17 && input.position)
  assert.deepEqual(await Array.fromAsync(client.streamSessionEvents(resolved.sessionId, {after: input.position}, signal)), events)
  const end = history.entries.find(entry => entry.type === 'call.outcome')!.position
  assert.deepEqual(await Array.fromAsync(client.streamSessionEvents(resolved.sessionId, {after: end}, signal)), [terminal])
  const reader = new Berry({url: second.url, token: 'reader'})
  await assert.rejects(reader.deleteSession(resolved.sessionId, signal), (e: unknown) => e instanceof ApiError && e.problem.status === 403)
  const released = await cli('delete', resolved.sessionId)
  assert.equal(released.code, 0, released.errors)
  assert.deepEqual(JSON.parse(released.output), {id: resolved.sessionId})
  await client.deleteSession(resolved.sessionId, signal)
  await assert.rejects(Array.fromAsync(client.streamSessionEvents(resolved.sessionId, {after: two.position}, signal)),
    (e: unknown) => e instanceof ApiError && e.problem.status === 410 && e.problem.reason === 'HISTORY_EXPIRED')
  await assert.rejects(client.startSession({binding: 'entry', input: 17, ...request}, signal),
    (e: unknown) => e instanceof ApiError && e.problem.reason === 'HISTORY_EXPIRED')
  assert.deepEqual((await client.listSessions({persist: true}, signal)).items, [])
  assert.equal(calls, 1)
})
