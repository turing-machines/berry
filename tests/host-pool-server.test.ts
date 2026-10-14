import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {request as httpRequest} from 'node:http'
import {mkdtemp, mkdir, writeFile, readFile, rm, lstat, symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {HostPoolServer} from '../composition/host-pool-server.ts'
import {buildAssembly} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'

async function retained(root: string, path: string) {
  const pool = new FileStorePool(1, root), store = new FileStore(path, {}, pool)
  try {assert.ok((await Array.fromAsync(store.read())).length > 0)}
  finally {await store.close(); await pool.close()}
}

function request(socketPath: string, path: string, body?: unknown, lost = false): Promise<{status: number; body: any}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({socketPath, path, method: body === undefined ? 'GET' : 'POST',
      headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(10_000)}, response => {
      if (lost) {response.destroy(); resolve({status: response.statusCode!, body: undefined}); return}
      let text = ''
      response.on('data', bytes => {text += bytes})
      response.once('end', () => {
        try {resolve({status: response.statusCode!, body: JSON.parse(text)})} catch (error) {reject(error)}
      })
      response.once('error', reject)
    })
    req.once('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

async function fixture(t: TestContext, capacity = 8, bundleOverride?: Uint8Array, leaseMs?: number) {
  const root = await mkdtemp(join(tmpdir(), 'berry-pool-control-')), source = join(root, 'echo')
  const owned: (() => Promise<void>)[] = []
  t.after(async () => {
    try {for (const close of owned.reverse()) await close()}
    finally {await rm(root, {recursive: true, force: true})}
  })
  await mkdir(source)
  await writeFile(join(source, 'package.yaml'), 'kind: agent\nname: test/echo\nversion: "1"\ntitle: Echo\ndescription: Retain the supplied input.\nentry: echo\n')
  await writeFile(join(source, 'echo.md'), '---\nname: echo\ndescription: Return the supplied input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n---\nexport default input => input\n')
  const declaration = join(root, 'assembly.yaml')
  await writeFile(declaration, 'capabilities: []\npackages: {test/echo: {version: "1", source: ./echo/package.yaml}}\nentry: test/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
  const bundle = bundleOverride ?? await buildAssembly(declaration)
  const options = {root, bundle, capacity, codeWorkers: 1, codeQueue: 32, components: {environment: {}}, ...(leaseMs ? {leaseMs} : {})}
  const pool = new HostPoolServer(options), socket = join(root, 'control.sock')
  owned.push(() => pool.close().catch(() => {}))
  await pool.listen(socket)
  const call = (path: string, body?: unknown, lost = false) => request(socket, path, body, lost)
  const prepare = async (sequence: number) => {
    const volumeId = randomUUID()
    for (const part of ['', 'workspace', 'state', 'home']) await mkdir(join(root, volumeId, part), {recursive: true})
    const input = {incarnation: pool.incarnation, sequence, volumeId, token: randomUUID()}
    const result = await call('/prepare', input)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    const identity = {incarnation: pool.incarnation, sequence, id: result.body.id}
    return {input, identity, result: result.body, path: join(root, volumeId, 'state', 'machine.sqlite')}
  }
  return {root, socket, pool, options, call, prepare, own: (close: () => Promise<void>) => owned.push(close)}
}

async function observed(t: TestContext, call: Awaited<ReturnType<typeof fixture>>['call'], identity: unknown, until: (value: any) => boolean) {
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(20_000)])
  for (;;) {
    signal.throwIfAborted()
    const result = await call('/observe', identity)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    if (until(result.body)) return result.body
    await delay(10, undefined, {signal})
  }
}

async function machine(url: string, token: string, path = '/machine', body?: unknown) {
  const result = await fetch(url + path, {method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000),
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
    ...(body === undefined ? {} : {body: JSON.stringify(body)})})
  return {status: result.status, body: await result.json() as any}
}

test('pool owns new data directories and expiry cannot be revived by a late renewal', async t => {
  const f = await fixture(t, 8, undefined, 150), volumeId = randomUUID()
  const prepared = await f.call('/prepare', {incarnation: f.pool.incarnation, sequence: 1, volumeId, token: randomUUID()})
  assert.equal(prepared.status, 200)
  assert.equal((await lstat(join(f.root, volumeId, 'workspace'))).isDirectory(), true)
  const identity = {incarnation: f.pool.incarnation, sequence: 1, id: prepared.body.id}
  await delay(200)
  const late = await f.call('/renew', identity)
  assert.equal(late.body.release, 'confirmed')
  assert.equal(late.body.stopping, true)
  assert.equal(late.body.remainingMs, 0)
  assert.equal((await f.call('/start', identity)).status, 409)
  await assert.rejects(readFile(join(f.root, volumeId, 'state', 'machine.sqlite')), {code: 'ENOENT'})
})

test('one shared expiry timer closes only the unrenewed machine and joins its writer', async t => {
  const f = await fixture(t, 8, undefined, 2500), first = await f.prepare(1), second = await f.prepare(2)
  await Promise.all([f.call('/start', first.identity), f.call('/start', second.identity)])
  const renewal = setInterval(() => {void f.call('/renew', second.identity)}, 100)
  t.after(() => clearInterval(renewal))
  const b = await observed(t, f.call, second.identity, value => value.phase === 'running')
  const closed = await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  assert.equal(closed.stopping, true)
  assert.equal((await machine(b.endpoint.url, second.input.token)).status, 200)
  clearInterval(renewal)
  await f.pool.close()
  await retained(f.root, first.path)
})

test('lease expiry follows renewed deadlines without scanning the retained receipt inventory', async t => {
  const f = await fixture(t, 8, undefined, 1000)
  let inventory: Map<unknown, {stopping: boolean}> | undefined
  const set = Map.prototype.set
  const capture = t.mock.method(Map.prototype, 'set', function(this: Map<unknown, any>, key: unknown, value: unknown) {
    if (value && typeof value === 'object' && 'deadline' in value && 'digest' in value && 'start' in value) inventory = this
    return set.call(this, key, value)
  })
  const first = await f.prepare(1), second = await f.prepare(2)
  capture.mock.restore()
  assert.ok(inventory)
  const scan = t.mock.method(inventory, 'values', () => {throw new Error('Expiry performed a full inventory scan')})
  try {
    await delay(600)
    assert.equal((await f.call('/renew', second.identity)).body.stopping, false)
    await delay(600)
    assert.equal(inventory.get(first.identity.sequence)!.stopping, true, 'Expiry must happen without an incoming request')
    assert.equal(inventory.get(second.identity.sequence)!.stopping, false, 'The original deadline must not expire a renewed lease')
  } finally {scan.mock.restore()}
})

test('private pool control prepares without execution and starts two real machines with distinct authority', async t => {
  const f = await fixture(t), first = await f.prepare(1), second = await f.prepare(2)
  assert.equal((await lstat(f.socket)).mode & 0o777, 0o600)
  assert.equal(first.result.phase, 'prepared')
  await assert.rejects(readFile(first.path), {code: 'ENOENT'})
  const {remainingMs, ...repeated} = (await f.call('/prepare', first.input)).body
  const {remainingMs: originalRemaining, ...originalPreparation} = first.result
  assert.deepEqual(repeated, originalPreparation)
  assert.ok(remainingMs > 0 && remainingMs <= originalRemaining, 'Repeated preparation cannot extend its lease')
  assert.equal((await f.call('/prepare', {...first.input, token: randomUUID()})).status, 409)
  await Promise.all([f.call('/start', first.identity), f.call('/start', second.identity)])
  const [a, b] = await Promise.all([first, second].map(item => observed(t, f.call, item.identity, value => value.phase === 'running')))
  assert.notEqual(a.endpoint.machineId, b.endpoint.machineId)
  assert.equal((await machine(b.endpoint.url, first.input.token)).status, 401)
  const receipt = await machine(a.endpoint.url, first.input.token, '/executions', {requestId: 'accepted', input: 'private result'})
  assert.equal(receipt.status, 202)
  assert.equal((await machine(b.endpoint.url, second.input.token, '/executions/' + encodeURIComponent(receipt.body.executionId))).status, 404)
  assert.equal((await f.call('/close', first.identity)).status, 200)
  const closed = await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  assert.equal(closed.endpoint, undefined)
  assert.equal((await machine(b.endpoint.url, second.input.token)).body.machineId, b.endpoint.machineId)
  assert.equal((await f.call('/start', first.identity)).body.release, 'confirmed')
  assert.equal((await fetch(a.endpoint.url + '/machine', {signal: AbortSignal.timeout(2000)})).status, 404)
  assert.equal((await f.call('/acknowledge', first.identity)).status, 200)
  assert.equal((await f.call('/prepare', first.input)).status, 410)
  assert.equal((await f.call('/observe', first.identity)).status, 410)
  await f.pool.close()
  await retained(f.root, first.path)
})

test('lost replies, concurrent repeats and stale identities cannot dispatch a second activation', async t => {
  const f = await fixture(t), first = await f.prepare(1)
  assert.equal((await f.call('/start', {...first.identity, incarnation: randomUUID()})).status, 409)
  assert.equal((await f.call('/start', {...first.identity, id: randomUUID()})).status, 409)
  await f.call('/start', first.identity, true)
  const ready = await observed(t, f.call, first.identity, value => value.phase === 'running')
  const receipts = await Promise.all(Array.from({length: 8}, () => f.call('/start', first.identity)))
  for (const receipt of receipts) assert.equal(receipt.body.endpoint.machineId, ready.endpoint.machineId)
  assert.equal((await f.call('/acknowledge', first.identity)).status, 409)
  await f.call('/close', first.identity, true)
  await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  await f.call('/acknowledge', first.identity, true)
  assert.equal((await f.call('/start', first.identity)).status, 410)
  const next = await f.prepare(2)
  assert.notEqual(next.identity.id, first.identity.id)
  assert.equal((await f.call('/close', {...next.identity, id: first.identity.id})).status, 409)
  assert.equal((await f.call('/observe', next.identity)).body.phase, 'prepared')
})

test('receipt collection bounds memory without allowing delayed starts or prepares to resurrect retired machines', async t => {
  const f = await fixture(t, 1), first = await f.prepare(1)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2})).status, 503)
  await f.call('/close', first.identity)
  assert.equal((await f.call('/start', first.identity)).status, 409)
  await f.call('/acknowledge', first.identity)
  const next = await f.prepare(3)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2})).status, 410)
  assert.equal((await f.call('/start', first.identity)).status, 410)
  assert.equal((await f.call('/')).body.retained, 1)
  assert.equal((await f.call('/observe', next.identity)).body.phase, 'prepared')
})

test('a malformed source is refused before storage acquisition and retains a collectable failure receipt', async t => {
  const f = await fixture(t, 1, new Uint8Array([1, 2, 3])), first = await f.prepare(1)
  await f.call('/start', first.identity)
  const failed = await observed(t, f.call, first.identity, value => value.phase === 'failed' && value.release === 'confirmed')
  assert.equal(failed.endpoint, undefined)
  assert.equal((await f.call('/observe', first.identity)).body.phase, 'failed', 'The original refusal stays visible before acknowledgement')
  assert.equal((await f.call('/acknowledge', first.identity)).status, 200)
  assert.equal((await f.call('/start', first.identity)).status, 410)
  await f.pool.close()
})

test('an unconfirmed assembly failure retains its receipt and cannot certify storage release', async t => {
  // The source passes structural validation; failure occurs only after the
  // activation starts opening the supplied storage and machine components.
  const memory = new Memory(), root = memory.put({implementation: 'assembly-v1', packages: [], capabilities: ['missing-entry'],
    entry: 'missing-entry', permissions: [], limits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}})
  const f = await fixture(t, 1, exportBundle(memory, root)), first = await f.prepare(1)
  await f.call('/start', first.identity)
  const failed = await observed(t, f.call, first.identity, value => value.release === 'unconfirmed')
  assert.equal(failed.phase, 'failed')
  await f.call('/close', first.identity)
  assert.equal((await f.call('/acknowledge', first.identity)).status, 409)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2})).status, 503)
  await assert.rejects(f.pool.close(), /shutdown is unconfirmed/)
})

test('pool control rejects path escapes, oversized input, changed intent and existing socket ownership', async t => {
  const f = await fixture(t), first = await f.prepare(1)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, volumeId: '../elsewhere'})).status, 400)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, account: {}})).status, 400)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, padding: 'x'.repeat(20_000)})).status, 413)
  assert.equal((await f.call('/start', {...first.identity, token: 'unexpected'})).status, 400)
  const volumeId = randomUUID()
  await symlink(join(f.root, first.input.volumeId), join(f.root, volumeId))
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, volumeId})).status, 409)
  const rival = new HostPoolServer(f.options)
  f.own(() => rival.close())
  await assert.rejects(rival.listen(f.socket), {code: 'EADDRINUSE'})
  await rival.close()
  assert.equal((await f.call('/')).body.incarnation, f.pool.incarnation)
})

test('the published pool process rejects the previous incarnation after SIGKILL and restores original machine History', async t => {
  const f = await fixture(t), first = await f.prepare(1), bundle = join(f.root, 'machine.bundle')
  await writeFile(bundle, f.options.bundle)
  await f.pool.close()
  const launch = async () => {
    const socket = join(f.root, randomUUID() + '.sock'), config = join(f.root, randomUUID() + '.json')
    await writeFile(config, JSON.stringify({root: f.root, bundle, socket, capacity: 8, codeWorkers: 1, codeQueue: 32}))
    const child = spawn(process.execPath, [fileURLToPath(new URL('../composition/serve-pool.ts', import.meta.url)), config],
      {stdio: ['ignore', 'pipe', 'pipe'], env: {PATH: process.env.PATH}})
    const closed = once(child, 'close'), ready = Promise.withResolvers<any>()
    let output = '', errors = ''
    child.stdout.on('data', data => {
      output += data
      if (output.includes('\n')) {
        try {ready.resolve(JSON.parse(output.split('\n')[0]!))} catch (error) {ready.reject(error)}
      }
    })
    child.stderr.on('data', data => {errors = (errors + data).slice(-4096)})
    child.once('error', ready.reject)
    child.once('close', () => ready.reject(new Error('Pool process stopped: ' + errors)))
    f.own(async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed})
    const timer = setTimeout(() => ready.reject(new Error('Pool startup timed out: ' + errors)), 20_000)
    const description = await ready.promise.finally(() => clearTimeout(timer))
    const call = (path: string, body?: unknown, lost = false) => request(socket, path, body, lost)
    const input = {...first.input, incarnation: description.incarnation}
    const prepared = await call('/prepare', input)
    assert.equal(prepared.status, 200, JSON.stringify(prepared.body))
    const identity = {incarnation: description.incarnation, sequence: input.sequence, id: prepared.body.id}
    await call('/start', identity)
    const started = await observed(t, call, identity, value => value.phase === 'running')
    return {child, closed, socket, call, identity, started}
  }
  const original = await launch()
  const requestBody = {requestId: 'retained-before-kill', input: 'original private value'}
  const receipt = await machine(original.started.endpoint.url, first.input.token, '/executions', requestBody)
  assert.equal(receipt.status, 202)
  const outcomePath = '/executions/' + encodeURIComponent(receipt.body.executionId)
  const deadline = AbortSignal.any([t.signal, AbortSignal.timeout(10_000)])
  let originalOutcome: any
  do {
    deadline.throwIfAborted()
    originalOutcome = (await machine(original.started.endpoint.url, first.input.token, outcomePath)).body
    if (!originalOutcome.outcome) await delay(10, undefined, {signal: deadline})
  } while (!originalOutcome.outcome)
  assert.equal(originalOutcome.outcome.content, requestBody.input)
  original.child.kill('SIGKILL')
  await original.closed
  const replacement = await launch()
  assert.notEqual(replacement.identity.incarnation, original.identity.incarnation)
  assert.equal((await replacement.call('/start', original.identity)).status, 409)
  assert.equal(replacement.started.endpoint.machineId, original.started.endpoint.machineId)
  assert.deepEqual((await machine(replacement.started.endpoint.url, first.input.token, '/executions', requestBody)).body, receipt.body)
  assert.deepEqual((await machine(replacement.started.endpoint.url, first.input.token, outcomePath)).body, originalOutcome)
  replacement.child.kill('SIGTERM')
  assert.deepEqual(await replacement.closed, [0, null])
  await assert.rejects(lstat(replacement.socket), {code: 'ENOENT'})
  await retained(f.root, first.path)
})
