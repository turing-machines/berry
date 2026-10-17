import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import {networkInterfaces} from 'node:os'
import { once } from 'node:events'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { FaultStore, program } from './helpers.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { History } from '../machine/history/history.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { ask, configuration, token } from './fixtures/server-bindings.ts'
import {hostAgentMachine} from './fixtures/host-agent.ts'
import type { Json } from '../machine/memory/value.ts'
import type { HostChannel } from '../server/channel.ts'
import {retainFile} from '../machine/files.ts'
import {Api} from '../clients/shared/api.ts'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {HTTPError} from '../server/request.ts'
import {Listener} from '../server/listener.ts'

test('shared keep-alive transport admits every valid pipelined request beyond one hundred uses', async t => {
  let accepted = 0
  const listener = new Listener(async (_request, response) => {
    accepted++
    response.writeHead(200, {'content-length': 2}).end('ok')
  })
  t.after(() => listener.close())
  const address = new URL(await listener.listen()), count = 128
  const socket = connect(Number(address.port), address.hostname)
  t.after(() => {socket.destroy()})
  socket.setTimeout(5000, () => socket.destroy(new Error('Pipelined responses timed out')))
  let received = ''
  socket.on('data', bytes => {received += bytes.toString()})
  await once(socket, 'connect')
  const closed = once(socket, 'close')
  socket.write(Array.from({length: count}, (_, index) => `GET /${index} HTTP/1.1\r\nHost: ${address.host}\r\nConnection: ${index === count - 1 ? 'close' : 'keep-alive'}\r\n\r\n`).join(''))
  await closed
  assert.equal(accepted, count)
  assert.deepEqual([...received.matchAll(/HTTP\/1\.1 (\d{3})/g)].map(match => Number(match[1])), Array(count).fill(200))
})

test('known channel refusals explain rejected resource changes without exposing unexpected failures', async t => {
  const resource: HostChannel = {name: 'change', read: async () => ({}),
    send: async input => {throw input === 'known' ? new HTTPError(409, 'Schedule changed; inspect its current version before updating') : new Error('private transport diagnostic')},
    subscribe: async function* () {yield {}}}
  const f = await fixture(t, undefined, undefined, [resource])
  const known = await f.request('/resources/change', 'known')
  assert.equal(known.status, 409)
  assert.deepEqual(await known.json(), {error: 'Schedule changed; inspect its current version before updating'})
  const unexpected = await f.request('/resources/change', 'unexpected')
  assert.equal(unexpected.status, 409)
  assert.deepEqual(await unexpected.json(), {error: 'Machine rejected the operation'})
})

test('handler replacement completes the original mutation reply and refuses new admission', async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let calls = 0
  const resource: HostChannel = {name: 'change', read: async () => ({}), send: async () => {
    calls++; entered.resolve(); await release.promise; return {accepted: true}
  }, subscribe: async function* () {yield {}}}
  const f = await fixture(t, undefined, undefined, [resource])
  const original = f.request('/resources/change', {})
  await entered.promise
  const drained = f.server.server.drain()
  assert.equal((await f.request('/resources/change', {})).status, 503)
  release.resolve()
  const response = await original
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), {accepted: true})
  await drained; await f.server.close()
  assert.equal(calls, 1)
})

async function fixture(t: TestContext, store?: FaultStore, clientOrigin?: string, resources: readonly HostChannel[] = [], bind?: 'all-ipv4') {
  const history = await History.open(store ?? new MemoryStore(), () => 'server-test')
  const bindings = new Bindings([ask])
  const control = await Control.open(history, bindings, new SystemClock(), 2)
  const machine = await hostAgentMachine({history, control, bindings}, configuration.entry)
  const server = new Host(machine, { ...configuration, ...(clientOrigin ? { clientOrigin } : {}), ...(bind ? {bind} : {}) }, new SystemClock(), resources)
  const url = await server.listen()
  t.after(async () => await server.close())
  const request = (path: string, body?: Json, headers: Record<string, string> = {}) => fetch(url + path, {
    method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const start = async (requestId = 'start') => {
    const response = await request('/sessions', { requestId, input: {} })
    assert.equal(response.status, 202)
    const { executionId } = await response.json() as { executionId: string }
    return { id: executionId, encoded: encodeURIComponent(executionId) }
  }
  return { machine, server, history, url, request, start }
}

test('explicit private-host IPv4 binding preserves the canonical Host, Origin and bearer boundary', async t => {
  const w = await fixture(t, undefined, undefined, [], 'all-ipv4')
  assert.equal((await w.request('/machine')).status, 200)
  assert.equal((await w.request('/machine', undefined, {authorization: ''})).status, 401)
  const hostStatus = await new Promise<number>((resolve, reject) => {
    httpRequest(w.url + '/machine', {headers: {host: 'tenant.example', authorization: `Bearer ${token}`},
      signal: AbortSignal.timeout(5000)}, response => {response.resume(); resolve(response.statusCode!)}).on('error', reject).end()
  })
  assert.equal(hostStatus, 403)
  const external = new URL(w.url)
  const address = Object.values(networkInterfaces()).flat().find(value => value?.family === 'IPv4' && !value.internal)?.address
  assert.ok(address, 'The explicit IPv4 listener witness requires a native host interface')
  external.hostname = address
  const connected = await new Promise<number>((resolve, reject) => {
    httpRequest(new URL('/machine', external), {headers: {host: new URL(w.url).host, authorization: `Bearer ${token}`},
      signal: AbortSignal.timeout(5000)}, response => {response.resume(); resolve(response.statusCode!)}).on('error', reject).end()
  })
  assert.equal(connected, 200, 'The explicitly selected listener must actually bind outside 127.0.0.1')
  assert.equal((await w.request('/machine', undefined, {origin: 'https://tenant.example'})).status, 403)
})

test('a person addresses threads, never the call executions inside them', async t => {
  const parent = program(({state, results}) => state === null
    ? {state: true, consume: [], calls: [{target: 'ask', args: {}}]}
    : {state, consume: results.map(result => result.id), calls: [], result: {status: 'completed', content: []}}, 'parent')
  const history = await History.open(new MemoryStore(), () => 'child-input-test')
  const bindings = new Bindings([parent, ask]), clock = new SystemClock()
  const control = await Control.open(history, bindings, clock, 2)
  const entry = {target: 'parent', permissions: ['ask']}
  const machine = await hostAgentMachine({history, control, bindings}, entry)
  const server = new Host(machine, {...configuration, entry}, clock)
  const url = await server.listen(); t.after(() => server.close())
  const client = new Api({url, token}, fetch), signal = AbortSignal.timeout(5000)
  await machine.start('parent', {}, ['ask'], {calls: 4, steps: 8, concurrency: 2, deadline: Date.now() + 10000})
  while (!machine.executions.some(execution => execution.parentCallId !== null && execution.waitingInput)) {
    signal.throwIfAborted(); await delay(5)
  }
  const child = machine.executions.find(execution => execution.parentCallId !== null)!
  await assert.rejects(client.sendInput(child.id, {id: 'child-input', content: 'Answer once'}, signal), /Unknown thread/)
  assert.equal(machine.executions.length, 2, 'Input cannot create a detached continuation of child work')
  assert.equal((await machine.read(child.id)).records.filter(record => record.direction === 'input').length, 0)
  // The person's client admits the person's messages; it cannot state another sender.
  const root = machine.executions.find(execution => execution.parentCallId === null)!.id
  for (const path of ['/threads/' + encodeURIComponent(root) + '/messages', '/ports/' + encodeURIComponent(root) + '/messages']) {
    const response = await fetch(url + path, {method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
      body: JSON.stringify({messages: [{id: 'forged', content: 'Hello', source: {endpoint: 'mail:inbox'}}]}), signal})
    assert.equal(response.status, 400, path); assert.match(await response.text(), /carries no source/)
  }
})

test('only declared OAuth callbacks bypass bearer admission and callback diagnostics cannot expose code material', async t => {
  let callbacks = 0, actions = 0
  const channel: HostChannel = {name: 'provider-auth', read: async () => ({}), send: async () => {actions++; return {}},
    async *subscribe() {}, async callback(parameters) {
      callbacks++
      if (parameters.state !== 'pending-state' || parameters.code !== 'one-use-code') throw new Error('Private callback detail: ' + parameters.code)
    }}
  const w = await fixture(t, undefined, undefined, [channel])
  const callback = '/resources/provider-auth/callback'
  const completed = await fetch(w.url + callback + '?state=pending-state&code=one-use-code')
  assert.equal(completed.status, 200); assert.match(await completed.text(), /Return to Berry/)
  assert.equal(completed.headers.get('referrer-policy'), 'no-referrer')
  const refused = await fetch(w.url + callback + '?state=wrong&code=private-code')
  assert.equal(refused.status, 400); assert.equal((await refused.text()).includes('private-code'), false)
  for (const path of ['/resources/provider-auth', '/resources/unknown/callback?state=x&code=y', '/machine']) {
    assert.equal((await fetch(w.url + path)).status, 401)
  }
  assert.equal((await fetch(w.url + callback + '?state=x&state=y&code=z')).status, 400)
  assert.equal((await fetch(w.url + callback + '?state=x&code=z', {method: 'POST'})).status, 401)
  assert.equal(callbacks, 2); assert.equal(actions, 0)
})

test('unresolved nested input references refuse admission without closing the host or consuming the request identity', async t => {
  const w = await fixture(t)
  const revision = w.history.revision
  const refused = await w.request('/sessions', {requestId: 'repairable', input: {nested: [{$ref: 'sha256:' + 'a'.repeat(64)}]}})
  assert.equal(refused.status, 409)
  assert.match(JSON.stringify(await refused.json()), /Unresolved content reference/)
  assert.equal(w.history.revision, revision)
  assert.equal(w.machine.executions.length, 0)
  assert.equal((await w.request('/machine')).status, 200)
  const started = await w.start('repairable')
  assert.equal(w.machine.inspect(started.id).outcome, null)
})

test('authenticated retained file delivery supports bounded seek, suffixes and HEAD without embedding payloads in JSON', async t => {
  const w = await fixture(t)
  const bytes = Buffer.alloc(1_048_590)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
  const {file} = await retainFile(value => w.history.retain(value), (async function* () {yield bytes})(), {filename: 'sample.mp4', mediaType: 'video/mp4'})
  const path = '/files/' + encodeURIComponent(file.$ref)
  assert.equal((await w.request(path, undefined, {authorization: ''})).status, 401)
  const response = await w.request(path, undefined, {range: 'bytes=1048570-1048580'})
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), `bytes 1048570-1048580/${bytes.length}`)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(1048570, 1048581))
  const suffix = await w.request(path, undefined, {range: 'bytes=-7'})
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), bytes.subarray(-7))
  for (const range of ['bytes=99999999-', 'bytes=0-1,4-5', 'bytes=-0', 'bytes=4-2', 'bytes=0-99999999999999999']) {
    const refused = await w.request(path, undefined, {range})
    assert.equal(refused.status, 416, range)
    assert.equal(refused.headers.get('content-range'), 'bytes */' + bytes.length)
  }
  const head = await fetch(w.url + path, {method: 'HEAD', headers: {authorization: `Bearer ${token}`}})
  assert.equal(head.status, 200); assert.equal(await head.text(), '')
  assert.equal(head.headers.get('content-length'), String(bytes.length))
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  const full = await w.request(path, undefined, {range: 'bytes=0-0', 'if-range': '"another-file"'})
  assert.equal(full.status, 200)
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)
  const client = new Api({url: w.url, token}, fetch)
  assert.deepEqual(Buffer.concat(await Array.fromAsync(client.file(file.$ref, AbortSignal.timeout(5000), {offset: 1048570, length: 11}))), bytes.subarray(1048570, 1048581))
})

test('binary client uploads bypass JSON size limits and a disconnected sender never publishes a complete file', async t => {
  const w = await fixture(t), client = new Api({url: w.url, token}, fetch)
  const bytes = Buffer.alloc(9 * 1_048_576 + 13, 37)
  const uploaded = await client.retainFile(new Blob([bytes], {type: 'application/octet-stream'}), 'uploaded.bin', AbortSignal.timeout(10000))
  assert.equal(uploaded.bytes, bytes.length)
  assert.equal(uploaded.sha256, 'sha256:' + createHash('sha256').update(bytes).digest('hex'))
  assert.deepEqual(Buffer.concat(await Array.fromAsync(client.file(uploaded.file.$ref, AbortSignal.timeout(5000), {offset: 8 * 1048576, length: 31}))), bytes.subarray(8 * 1048576, 8 * 1048576 + 31))
  const before = w.history.revision
  const denied = await fetch(w.url + '/files', {method: 'POST', body: 'forbidden', headers: {'content-type': 'application/octet-stream', 'x-berry-filename': 'denied.bin'}})
  assert.equal(denied.status, 401); assert.equal(w.history.revision, before)
  const roots = new Set(w.history.roots)
  const request = httpRequest(w.url + '/files', {method: 'POST', headers: {authorization: `Bearer ${token}`,
    'content-type': 'application/octet-stream', 'x-berry-filename': 'interrupted.bin'}})
  request.on('error', () => {})
  request.write(Buffer.alloc(2 * 1048576, 73))
  for (let i = 0; i < 200 && w.history.roots.length === roots.size; i++) await delay(10)
  assert.ok(w.history.roots.length > roots.size, 'At least one original chunk reached durable admission before disconnection')
  const closed = new Promise<void>(resolve => request.once('close', resolve))
  request.destroy(); await closed
  await delay(30)
  for (const root of w.history.roots.filter(root => !roots.has(root))) assert.equal(typeof await w.history.value(root), 'string')
  assert.equal((await w.request('/machine')).status, 200)
})

test('bundle capacity refusal remains a complete HTTP error rather than a truncated success', async t => {
  const {request, history} = await fixture(t)
  await history.commit(history.revision, [{type: 'export-test'}], ['payload'.repeat(1000)])
  const bytes = await history.export()
  const rejected = await request(`/bundles?bytes=${bytes.length - 1}&values=100`)
  assert.equal(rejected.status, 409)
  assert.match(JSON.stringify(await rejected.json()), /Bundle byte limit exceeded/)
  const accepted = await request(`/bundles?bytes=${bytes.length}&values=100`)
  assert.equal(accepted.status, 200)
  assert.deepEqual(new Uint8Array(await accepted.arrayBuffer()), bytes)
})

// A sign-in during cold start outlasted a fixed 15-second server allowance and
// was reported as an uncertain mutation, though it completed within its own bounds.
test('a request ends when its caller stops waiting, never on a server clock', async t => {
  const arrived = Promise.withResolvers<void>(), sent = Promise.withResolvers<void>(), settled = Promise.withResolvers<Json>()
  let aborted = false
  const resource: HostChannel = {name: 'slow', read: signal => new Promise((_resolve, reject) => {
    arrived.resolve()
    signal.addEventListener('abort', () => {aborted = true; reject(signal.reason)}, {once: true})
  }), send: () => {sent.resolve(); return settled.promise}, async *subscribe() {}}
  const w = await fixture(t, undefined, undefined, [resource])
  const work = await w.start()
  t.mock.timers.enable({apis: ['setTimeout']})
  const headers = {authorization: `Bearer ${token}`, 'content-type': 'application/json'}
  const action = fetch(w.url + '/resources/slow', {method: 'POST', headers, body: '{}'})
  await sent.promise
  t.mock.timers.tick(60000)
  settled.resolve({phase: 'connected'})
  const answered = await action
  assert.equal(answered.status, 200)
  assert.deepEqual(await answered.json(), {phase: 'connected'})
  const caller = new AbortController()
  const read = fetch(w.url + '/resources/slow', {headers, signal: caller.signal}).catch(() => undefined)
  await arrived.promise
  t.mock.timers.tick(60000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(aborted, false, 'Only the caller ends its request')
  caller.abort(); await read
  for (let i = 0; !aborted && i < 100; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(aborted, true, 'A caller that stops waiting releases the work it was waiting for')
  assert.equal(w.machine.inspect(work.id).outcome, null)
  t.mock.timers.reset()
  assert.equal((await w.request('/machine')).status, 200)
})

test('host resources inherit HTTP authority and release transient observers without replaying actions', async t => {
  let writes = 0, detached = false
  const resource: HostChannel = { name: 'browser', read: async () => ({ writes }), send: async () => ({ writes: ++writes }),
    async *subscribe(signal) {
      try {
        yield { type: 'state', writes }
        await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }) })
      } finally { detached = true }
    },
  }
  const w = await fixture(t, undefined, 'http://127.0.0.1:17891', [resource])
  const revision = w.machine.revision
  assert.deepEqual((await (await w.request('/machine')).json()).resources, ['browser', 'ag-ui'])
  for (const [headers, status] of [[{ authorization: '' }, 401], [{ origin: 'https://untrusted.example' }, 403]] as const) {
    const denied = await w.request('/resources/browser', {}, headers)
    assert.equal(denied.status, status); await denied.text()
  }
  assert.equal(writes, 0)
  assert.deepEqual(await (await w.request('/resources/browser', {})).json(), { writes: 1 })
  const response = await w.request('/resources/browser/events')
  const reader = response.body!.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: \{"type":"state","writes":1\}/)
  await reader.cancel()
  for (let i = 0; !detached && i < 30; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(detached, true)
  assert.equal(writes, 1)
  assert.equal(w.machine.revision, revision, 'Transient resource observations are not execution history')
  const replay = await w.request('/resources/browser/events', undefined, { 'last-event-id': '1' })
  assert.equal(replay.status, 400); await replay.text()
})

test('a quiet event stream keeps answering so an idle relay never ends it', async t => {
  // The desktop relays window streams with Node's fetch, which ended a stream
  // after 300 s without bytes: the workspace view stopped following its files.
  const resource: HostChannel = {name: 'browser', read: async () => null, send: async () => null,
    async *subscribe(signal) {
      yield {type: 'state'}
      await new Promise<void>(resolve => {if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), {once: true})})
    },
  }
  const w = await fixture(t, undefined, 'http://127.0.0.1:17891', [resource])
  const reader = (await fetch(w.url + '/resources/browser/events', {headers: {authorization: `Bearer ${token}`}, signal: AbortSignal.timeout(30000)})).body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes('data: {"type":"state"}')) text += decoder.decode((await reader.read()).value)
  const started = Date.now(), beat = await reader.read()
  assert.equal(decoder.decode(beat.value), ':\n\n')
  assert.ok(Date.now() - started < 16000)
  await reader.cancel()
})

test('one explicit browser origin permits preflight but never replaces bearer authentication', async t => {
  const origin = 'http://127.0.0.1:17891'
  const w = await fixture(t, undefined, origin)
  for (const [candidate, method, headers, expected] of [
    [origin, 'POST', 'authorization,content-type', 204],
    ['https://untrusted.example', 'POST', 'authorization', 403],
    ['null', 'POST', 'authorization', 403],
    [origin, 'DELETE', 'authorization', 403],
    [origin, 'POST', 'x-extra', 403],
  ] as const) {
    const response = await fetch(w.url + '/sessions', { method: 'OPTIONS', signal: AbortSignal.timeout(3000),
      headers: { origin: candidate, 'access-control-request-method': method, 'access-control-request-headers': headers } })
    assert.equal(response.status, expected)
    await response.text()
  }
  const denied = await w.request('/machine', undefined, { origin, authorization: '' })
  assert.equal(denied.status, 401)
  assert.equal(denied.headers.get('access-control-allow-origin'), origin)
  await denied.text()
  const accepted = await w.request('/machine', undefined, { origin })
  assert.equal(accepted.status, 200)
  assert.equal(accepted.headers.get('vary'), 'Origin')
  assert.equal(accepted.headers.get('access-control-allow-credentials'), null)
  await accepted.text()
})

async function page(reader: ReadableStreamDefaultReader<Uint8Array>, pending: { text: string }) {
  while (!pending.text.includes('\n\n')) {
    const next = await reader.read()
    assert.equal(next.done, false, 'Expected another SSE page')
    pending.text += new TextDecoder().decode(next.value)
  }
  const end = pending.text.indexOf('\n\n')
  const event = pending.text.slice(0, end)
  pending.text = pending.text.slice(end + 2)
  const data = event.split('\n').find(line => line.startsWith('data: '))!
  const value = JSON.parse(data.slice(6))
  assert.equal(Number(event.split('\n')[0]!.slice(4)), value.cursor)
  return value
}

test('HTTP admission fixes authority and bounds request syntax, media size and listener access', async t => {
  const w = await fixture(t)
  for (const [path, body, headers, status] of [
    ['/machine', undefined, { authorization: '' }, 401],
    ['/machine', undefined, { origin: 'https://example.com' }, 403],
    ['/machine?extra=1', undefined, {}, 400],
    ['/unknown', undefined, {}, 404],
    ['/executions/missing', undefined, {}, 404],
    ['/values/missing', undefined, {}, 404],
    ['/sessions', { requestId: 'x', permissions: ['anything'] }, {}, 400],
    ['/sessions', {}, {}, 400],
    ['/sessions', { requestId: 'x', input: {} }, { 'content-type': 'text/plain' }, 415],
    ['/sessions', { requestId: 'x', input: {} }, { 'content-encoding': 'gzip' }, 415],
    ['/sessions', { requestId: 'x', input: 'wrong input type' }, {}, 409],
  ] as const) {
    const response = await w.request(path, body, headers)
    assert.equal(response.status, status, `${path} ${JSON.stringify(headers)}`)
    await response.text()
  }
  const hostStatus = await new Promise<number>((resolve, reject) => {
    httpRequest(w.url + '/machine', { headers: { host: 'example.com', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000) }, response => {
      resolve(response.statusCode!)
      response.resume()
    }).on('error', reject).end()
  })
  assert.equal(hostStatus, 403)
  for (const bytes of [Buffer.from('{'), Buffer.from([0xff])]) {
    const response = await fetch(w.url + '/sessions', { method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: bytes })
    assert.equal(response.status, 400)
    await response.text()
  }
  // Chunked input proves the bound does not rely on the declared Content-Length.
  const oversized = await new Promise<number>(resolve => {
    const request = httpRequest(w.url + '/sessions', { method: 'POST', headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', 'transfer-encoding': 'chunked',
    }, signal: AbortSignal.timeout(5000) }, response => {
      resolve(response.statusCode!)
      response.resume()
    })
    request.on('error', () => resolve(-1))
    request.end(' '.repeat(8_388_609))
  })
  assert.equal(oversized, 413)
  assert.equal(w.machine.executions.length, 0)
})

test('an accepted event stream answers before its first event', async t => {
  const quiet: HostChannel = {name: 'quiet', read: async () => null, send: async () => null,
    async *subscribe(signal) {await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}))}}
  const w = await fixture(t, undefined, undefined, [quiet])
  const response = await w.request('/observations?topics=resources/quiet')
  assert.equal(response.status, 200, 'The headers leave while the resource has said nothing yet')
  assert.match(response.headers.get('content-type')!, /text\/event-stream/)
  await response.body!.cancel()
})

test('concurrent duplicate starts, media input and reconnecting SSE use the existing machine journal', async t => {
  const w = await fixture(t)
  const [first, duplicate] = await Promise.all([w.start(), w.start()])
  assert.equal(first.id, duplicate.id)
  assert.equal(w.machine.executions.length, 1)
  const response = await w.request(`/ports/${first.encoded}/events?limit=1`)
  assert.match(response.headers.get('content-type')!, /text\/event-stream/)
  const reader = response.body!.getReader(), pending = { text: '' }
  const progress = await page(reader, pending)
  const question = await page(reader, pending)
  assert.equal(progress.records[0].kind, 'progress')
  assert.equal(question.records[0].content, 'Which format?')
  await reader.cancel()
  assert.equal(w.machine.inspect(first.id).outcome, null)
  const media = { parts: [{ text: 'JSON please' }, { mediaType: 'audio/wav', raw: 'YWJj' }] }
  const input = { messages: [{ id: 'answer-1', content: media }] }
  for (let i = 0; i < 2; i++) {
    const accepted = await w.request(`/ports/${first.encoded}/messages`, input)
    assert.equal(accepted.status, 200)
    assert.deepEqual(await accepted.json(), { sequences: [3] })
  }
  const resumed = await w.request(`/ports/${first.encoded}/events?limit=1`, undefined, { 'last-event-id': String(question.cursor) })
  const tail = [], next = resumed.body!.getReader(), buffer = { text: '' }
  for (;;) {
    const value = await page(next, buffer)
    tail.push(value)
    if (value.outcome && !value.more) break
  }
  assert.deepEqual(tail.flatMap(value => value.records.map((record: any) => record.sequence)), [3, 4])
  assert.deepEqual(tail.at(-1).outcome, { status: 'completed', content: [media] })
  assert.equal((await next.read()).done, true)
  const inspected = await w.request(`/executions/${first.encoded}`)
  const view = await inspected.json() as { input: string }
  assert.deepEqual(await (await w.request('/values/' + encodeURIComponent(view.input))).json(), {})
  assert.equal((await w.request(`/ports/${first.encoded}/events?after=1`, undefined, { 'last-event-id': '2' })).status, 400)
  assert.equal((await w.request('/sessions', { requestId: 'start', input: { changed: true } })).status, 409)
})

test('cancellation closes observers while server shutdown preserves unfinished executions', async t => {
  const w = await fixture(t)
  const first = await w.start('cancel'), second = await w.start('keep')
  const stream = await w.request(`/ports/${first.encoded}/events?after=2`)
  const reader = stream.body!.getReader(), pending = { text: '' }
  assert.equal((await page(reader, pending)).outcome, null)
  const closed = await (await w.request(`/threads/${first.encoded}/close`, {})).json() as any
  assert.equal(closed.outcome.status, 'cancelled')
  assert.equal(closed.closed, true)
  assert.equal((await page(reader, pending)).outcome.status, 'cancelled')
  assert.equal((await reader.read()).done, true)
  const open = await w.request(`/ports/${second.encoded}/events`)
  const openReader = open.body!.getReader()
  await openReader.read()
  await w.server.close()
  await w.server.closed
  await assert.rejects(async () => { while (!(await openReader.read()).done) {} })
  assert.equal(w.machine.inspect(second.id).outcome, null)
  assert.equal(w.machine.available, false)
})

test('an uncertain HTTP start stops the server and does not dispatch unacknowledged work', async t => {
  const store = new FaultStore()
  const w = await fixture(t, store)
  store.failAt = w.history.revision
  store.after = true
  // A lost connection is permitted when the machine fails before sending its 503.
  const response = await w.request('/sessions', { requestId: 'lost', input: {} }).catch(() => null)
  if (response) assert.equal(response.status, 503)
  await assert.rejects(w.server.closed, /storage failure/)
  const events = (await Array.fromAsync(store.read())).flatMap(record => JSON.parse(record).commit.events)
  assert.equal(events.filter((event: any) => event.type === 'execution.started').length, 1)
  assert.equal(events.filter((event: any) => event.type === 'execution.stepped').length, 0)
})

for (const method of ['GET', 'POST']) test(`a stalled ${method} resource stream releases its observer without cancelling computation`, { timeout: 16000 }, async t => {
  const content = 'x'.repeat(1_048_576)
  const history = await History.open(new MemoryStore(), () => 'slow-observer')
  const bindings = new Bindings([{ ...ask,
    step: () => ({ state: 'done', consume: [], calls: [], result: { status: 'completed', content: [] } }),
  }])
  const control = await Control.open(history, bindings, new SystemClock(), 2)
  const machine = await hostAgentMachine({history, control, bindings}, configuration.entry)
  let emitted = 0, disposed = false
  // A finite 12 MiB page can fit entirely in Windows TCP buffers. Produce on
  // demand until the transport really stalls, without accumulating a payload.
  async function* observe() {
    try { for (;;) { emitted++; yield content } }
    finally { disposed = true }
  }
  const server = new Host(machine, configuration, new SystemClock(), [{ name: 'slow',
    read: async () => null, send: async () => null, subscribe: observe, stream: observe }])
  t.after(async () => await server.close())
  const url = new URL(await server.listen())
  const started = await fetch(url + 'sessions', { method: 'POST', signal: AbortSignal.timeout(3000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ requestId: 'large', input: {} }) })
  const { executionId } = await started.json() as { executionId: string }
  const socket = connect(Number(url.port), url.hostname)
  t.after(() => socket.destroy())
  const closed = once(socket, 'close')
  await once(socket, 'connect')
  socket.write(`${method} /resources/slow/events HTTP/1.1\r\nHost: ${url.host}\r\nAuthorization: Bearer ${token}\r\n${method === 'POST' ? 'Content-Type: application/json\r\nContent-Length: 4\r\n' : ''}\r\n${method === 'POST' ? 'null' : ''}`)
  socket.pause()
  let received = 0, tail = ''
  socket.on('data', bytes => { received += bytes.length; tail = (tail + bytes.subarray(-16).toString()).slice(-16) })
  await new Promise(resolve => setTimeout(resolve, 11000))
  assert.equal(machine.inspect(executionId).outcome?.status, 'completed')
  assert.equal(disposed, true, 'The stalled iterator must be released at the write deadline')
  const acceptedPrefix = emitted
  socket.resume()
  await closed
  assert.ok(received > 0)
  assert.equal(emitted, acceptedPrefix, 'A released observer cannot resume production')
  // An OS may still deliver every already-buffered byte after destroy. The
  // invariant is an aborted HTTP stream, not loss of a particular TCP prefix.
  assert.equal(tail.endsWith('0\r\n\r\n'), false, 'The aborted stream has no successful chunked terminator')
})
