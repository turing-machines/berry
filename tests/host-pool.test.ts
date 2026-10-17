import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {HostPool, type HostUse} from '../composition/host-pool.ts'
import {AssemblySource, buildAssembly} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool, type StoreOptions} from '../adapters/stores/pool.ts'
import {spawn, ChildProcess} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import type {HostAnnouncement} from '../composition/run-host.ts'
import {Host} from '../composition/host.ts'
import {ResidentHosts} from '../composition/resident-hosts.ts'
import {request as rawRequest} from 'node:http'
import {readFile} from 'node:fs/promises'
import {readEvents} from '../adapters/http/events.ts'
import {Api} from '../clients/shared/api.ts'
import {Client} from '../clients/app/src/client.ts'
import {randomUUID} from 'node:crypto'

function groupProcesses(t: TestContext, observe?: (message: any, worker: ChildProcess) => void): ChildProcess[] {
  const groups: ChildProcess[] = []
  // Node installs send on each IPC-enabled child after spawning; it is not a
  // prototype method. Observe the original transport after that installation.
  const prototype = ChildProcess.prototype as ChildProcess & {spawn(options: unknown): unknown}
  const spawn = prototype.spawn
  t.mock.method(prototype, 'spawn', function(this: ChildProcess, options: unknown) {
    const result = spawn.call(this, options)
    if (this.send) {
      const send = this.send
      t.mock.method(this, 'send', function(this: ChildProcess, ...args: Parameters<ChildProcess['send']>) {
        if ((args[0] as {kind?: string})?.kind === 'configure') groups.push(this)
        observe?.(args[0], this)
        return send.apply(this, args)
      })
    }
    return result
  })
  return groups
}

async function fixture(t: TestContext, options: {resident?: boolean; workers?: number; storageWorkers?: number; vault?: boolean; idleMs?: number; schedules?: boolean; waiting?: boolean; residentLimit?: number} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-pool-')), source = join(root, 'echo')
  let owned: HostPool | ResidentHosts | undefined
  const children: (() => Promise<void>)[] = []
  t.after(async () => {
    try {await Promise.all(children.map(close => close())); await owned?.close().catch(() => {})}
    finally {await rm(root, {recursive: true, force: true})}
  })
  await mkdir(source)
  await writeFile(join(source, 'package.yaml'), 'kind: agent\nname: test/echo\nversion: "1"\ntitle: Echo\ndescription: Retain the supplied input.\nentry: echo\n')
  await writeFile(join(source, 'echo.md'), '---\nname: echo\ndescription: Return the supplied input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n'
    + (options.waiting ? 'port: {input: true, output: true, limits: {messages: 64, bytes: 16384, pending: 8}}\n' : '')
    + '---\n' + (options.waiting ? 'export default async (input, tools, context) => { await context.receive(); return (await context.receive()).content }\n' : 'export default input => input\n'))
  const declaration = join(root, 'assembly.yaml')
  await writeFile(declaration, 'capabilities: ' + (options.schedules ? '[machine.schedule.create]' : '[]') + '\npackages: {test/echo: {version: "1", source: ./echo/package.yaml}'
    + (options.vault ? ', berry/vault: {version: "1"}' : '') + '}\nentry: test/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
  const bundle = await buildAssembly(declaration)
  const pool = options.resident ? new ResidentHosts(root, options.workers ?? 1, 32, undefined, options.workers ?? 1)
    : new HostPool(root, options.workers ?? 1, 32, undefined, options.storageWorkers ?? options.workers ?? 1, options.idleMs ?? 0, options.residentLimit)
  owned = pool
  const configuration = async (name: string) => {
    const workspace = join(root, name)
    await mkdir(workspace)
    return {bundle, token: name.padEnd(48, '-'), components: {workspace, state: join(root, name + '.sqlite'), environment: {}}}
  }
  return {root, pool, configuration, own: (close: () => Promise<void>) => children.push(close)}
}

async function client(use: Pick<HostUse, 'ready'>, token: string) {
  const endpoint = await use.ready
  const response = (path: string, body?: unknown, bearer = token) => fetch(endpoint.url + path, {
    method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(10_000),
    headers: {authorization: 'Bearer ' + bearer, 'content-type': 'application/json'},
    ...(body === undefined ? {} : {body: JSON.stringify(body)})})
  const request = async (path: string, body?: unknown) => {
    const result = await response(path, body), value = await result.json()
    assert.equal(result.ok, true, JSON.stringify(value))
    return value as any
  }
  return {...endpoint, response, request}
}

async function completed(t: TestContext, connection: Awaited<ReturnType<typeof client>>, id: string) {
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(10_000)])
  for (;;) {
    signal.throwIfAborted()
    const value = await connection.request('/executions/' + encodeURIComponent(id))
    if (value.outcome) return value
    await delay(10, undefined, {signal})
  }
}

async function* observation(response: Response) {
  assert.equal(response.status, 200)
  const reader = response.body!.getReader()
  async function* chunks() {
    try {for (;;) {const chunk = await reader.read(); if (chunk.done) return; yield chunk.value}}
    finally {await reader.cancel().catch(() => {}); reader.releaseLock()}
  }
  for await (const frame of readEvents(chunks(), 20_971_520)) if ('event' in frame) yield frame.event
}

test('verified source is exported once while borrowed and released after the last logical machine', async t => {
  const f = await fixture(t), a = await f.configuration('source-first'), b = await f.configuration('source-second')
  const source = new AssemblySource(a.bundle), exported = t.mock.method(AssemblySource.prototype, 'bundle')
  const first = f.pool.open('first', {...a, bundle: source}), second = f.pool.open('second', {...b, bundle: source})
  assert.equal(exported.mock.callCount(), 1)
  const [left, right] = await Promise.all([client(first, a.token), client(second, b.token)])
  assert.notEqual(left.machineId, right.machineId)
  assert.ok(f.pool instanceof HostPool)
  assert.deepEqual((await f.pool.statistics()).artifacts, {count: 1, bytes: a.bundle.byteLength})
  await Promise.all([first.close(), second.close()])
  assert.deepEqual((await f.pool.statistics()).artifacts, {count: 0, bytes: 0})
  const restored = f.pool.open('restored', {...a, bundle: source})
  assert.equal(exported.mock.callCount(), 2, 'A weak identity cache must not retain the released transfer bytes')
  assert.equal((await client(restored, a.token)).machineId, left.machineId)
})

test('mutable source bytes cannot reuse an earlier machine snapshot after the caller changes them', async t => {
  const f = await fixture(t), a = await f.configuration('mutable-first'), b = await f.configuration('mutable-second')
  const first = f.pool.open('first', a)
  a.bundle.fill(0)
  const second = f.pool.open('second', {...b, bundle: a.bundle})
  await assert.rejects(second.ready, /bundle/i)
  await second.released
  const left = await client(first, a.token)
  const receipt = await left.request('/sessions', {requestId: 'original-source', input: 'unchanged'})
  assert.equal((await completed(t, left, receipt.executionId)).outcome.content, 'unchanged')
  assert.ok(f.pool instanceof HostPool)
  assert.equal((await f.pool.statistics()).artifacts.count, 1)
})

test('ordinary machine hosts share a process and evaluator while retaining independent HTTP authority and durable identity', async t => {
  const sources: Uint8Array[] = []
  groupProcesses(t, message => {if (message.kind === 'open' && message.start.bundle) sources.push(message.start.bundle)})
  const f = await fixture(t), a = await f.configuration('first'), b = await f.configuration('second')
  const first = f.pool.open('first', a), second = f.pool.open('second', b)
  const [ca, cb] = await Promise.all([client(first, a.token), client(second, b.token)])
  assert.equal(sources.length, 1, 'Identical source crosses the process boundary once while borrowed')
  assert.deepEqual(sources[0], a.bundle)
  assert.ok(f.pool instanceof HostPool)
  const groups = (await f.pool.statistics()).groups.filter(group => group !== undefined)
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0]!.sources, {count: 1, bytes: a.bundle.byteLength}, 'Both activations borrow one validated source')
  assert.notEqual(groups[0]!.pid, process.pid, 'The shared group owns a separate reclaimable address space')
  assert.notEqual(ca.machineId, cb.machineId)
  assert.notEqual(ca.url, cb.url)
  assert.equal(new URL(ca.url).origin, new URL(cb.url).origin, 'Both machines must use the same physical listener')
  assert.equal((await fetch(ca.url + '/machine', {headers: {authorization: 'Bearer ' + a.token, origin: new URL(ca.url).origin}})).status, 200)
  const spoofedHost = await new Promise<number>((resolve, reject) => {
    const request = rawRequest(ca.url + '/machine', {headers: {authorization: 'Bearer ' + a.token, host: 'untrusted.example'}}, response => {
      response.resume(); response.once('end', () => resolve(response.statusCode!))
    })
    request.once('error', reject); request.end()
  })
  assert.equal(spoofedHost, 403)
  assert.equal((await fetch(ca.url + '/machine', {headers: {authorization: 'Bearer ' + a.token, origin: 'https://untrusted.example'}})).status, 403)
  assert.equal((await cb.response('/machine', undefined, a.token)).status, 401)
  const ra = await ca.request('/sessions', {requestId: 'same-request', input: 'first private value'})
  const rb = await cb.request('/sessions', {requestId: 'same-request', input: 'second private value'})
  assert.notEqual(ra.executionId, rb.executionId)
  assert.equal((await completed(t, ca, ra.executionId)).outcome.content, 'first private value')
  assert.equal((await completed(t, cb, rb.executionId)).outcome.content, 'second private value')
  assert.equal((await cb.response('/executions/' + encodeURIComponent(ra.executionId))).status, 404)
  await first.close()
  assert.equal(f.pool.get('first'), undefined)
  assert.equal((await cb.request('/machine')).machineId, cb.machineId)
  const restored = f.pool.open('first-restored', a), cr = await client(restored, a.token)
  assert.equal(cr.machineId, ca.machineId)
  assert.deepEqual(await cr.request('/sessions', {requestId: 'same-request', input: 'first private value'}), ra)
  assert.equal((await cr.request('/executions/' + encodeURIComponent(ra.executionId))).outcome.content, 'first private value')
  await Promise.all([restored.close(), second.close()])
  await f.pool.close()
})

test('failed or duplicate activation cannot replace an owned machine or close its peer', async t => {
  const f = await fixture(t), a = await f.configuration('owner'), b = await f.configuration('peer')
  const first = f.pool.open('owner', a), peer = f.pool.open('peer', b)
  assert.throws(() => f.pool.open('owner', b), /already owned/)
  const [ca, cb] = await Promise.all([client(first, a.token), client(peer, b.token)])
  const before = await ca.request('/machine')
  const collision = f.pool.open('collision', {...b, components: {...b.components, state: a.components.state}})
  await assert.rejects(collision.ready, /already owned/i)
  await assert.rejects(collision.closed, /already owned/i)
  await collision.released
  assert.equal(f.pool.get('collision'), undefined, 'A namespace collision refused before dispatch owns no writer')
  assert.deepEqual(await ca.request('/machine'), before)
  const receipt = await cb.request('/sessions', {requestId: 'after-neighbor-failure', input: 'still available'})
  assert.equal((await completed(t, cb, receipt.executionId)).outcome.content, 'still available')
  await Promise.all([first.close(), peer.close()])
  await f.pool.close()
  // A fresh physical owner reads both namespaces after the failed activation's
  // cleanup, independently of the original pool's in-memory accounting.
  const storage = new FileStorePool(1, f.root)
  try {for (const start of [a, b]) {
    const store = new FileStore(start.components.state, {}, storage)
    try {assert.ok((await Array.fromAsync(store.read())).length > 0)} finally {await store.close()}
  }} finally {await storage.close()}
})

test('early cancellation joins original activation and does not install process signal handlers', async t => {
  const f = await fixture(t), a = await f.configuration('cancelled'), signals = ['SIGINT', 'SIGTERM'] as const
  const listeners = signals.map(signal => process.listeners(signal))
  const use = f.pool.open('cancelled', a)
  await use.close()
  await assert.rejects(use.ready, /closed before/)
  assert.equal(f.pool.get('cancelled'), undefined)
  assert.deepEqual(signals.map(signal => process.listeners(signal)), listeners)
  const restarted = f.pool.open('restarted', a), c = await client(restarted, a.token)
  assert.ok(c.machineId)
  await restarted.close()
  await f.pool.close()
  assert.throws(() => f.pool.open('late', a), /closing/)
})

test('one malformed assembly fails its own activation while another original machine stays usable', async t => {
  const f = await fixture(t), good = await f.configuration('good'), bad = await f.configuration('bad')
  const peer = f.pool.open('good', good), failed = f.pool.open('bad', {...bad, bundle: new Uint8Array([1, 2, 3])})
  await assert.rejects(failed.ready)
  await assert.rejects(failed.closed)
  await failed.released
  assert.equal(f.pool.get('bad'), undefined, 'Malformed input is refused before a machine or storage writer is acquired')
  const c = await client(peer, good.token)
  assert.equal((await c.request('/machine')).machineId, c.machineId)
  await peer.close()
  await f.pool.close()
})

test('a failed handler attachment with confirmed cleanup can reopen without stopping its neighbor', async t => {
  const f = await fixture(t, {resident: true}), bad = await f.configuration('occupied'), good = await f.configuration('neighbor')
  const peer = f.pool.open('neighbor', good)
  await peer.ready
  const open = t.mock.method(Host.prototype, 'open', () => Promise.reject(new Error('Handler attachment rejected')))
  const failed = f.pool.open('occupied', bad)
  await assert.rejects(failed.ready, /Handler attachment rejected/)
  await assert.rejects(failed.closed, /Handler attachment rejected/)
  await failed.close()
  await failed.released
  open.mock.restore()
  assert.equal(f.pool.get('occupied'), undefined)
  // Reacquire the released namespace through the same physical owner while its
  // peer remains active; no independent connection may bypass shard ownership.
  const restored = f.pool.open('occupied', bad), connection = await client(restored, bad.token)
  const neighbor = await client(peer, good.token)
  for (const c of [connection, neighbor]) {
    const receipt = await c.request('/sessions', {requestId: 'after-port-failure', input: 'available'})
    assert.equal((await completed(t, c, receipt.executionId)).outcome.content, 'available')
  }
  // Repeated cleanup of the old use cannot remove the replacement activation.
  await failed.close()
  assert.equal(f.pool.get('occupied'), restored)
  await f.pool.close()
})

test('closing a readable machine before initialization joins cleanup and permits recovery of its original identity', async t => {
  const f = await fixture(t), start = await f.configuration('interrupted')
  const opening = f.pool.open('opening', start)
  let initialized = false
  void opening.ready.then(() => {initialized = true}, () => {})
  const address = await opening.readable
  assert.equal(initialized, false)
  await opening.close()
  await assert.rejects(opening.ready, /closed before/)
  const restored = f.pool.open('restored', start), connection = await client(restored, start.token)
  assert.equal(connection.machineId, address.machineId)
  const receipt = await connection.request('/sessions', {requestId: 'after-interrupted-open', input: 'recovered'})
  assert.equal((await completed(t, connection, receipt.executionId)).outcome.content, 'recovered')
  await restored.close()
})

test('loss of the shared Node process restores both original machines and accepted receipts from their own writers', async t => {
  const f = await fixture(t), a = await f.configuration('first'), b = await f.configuration('second')
  const bundlePath = join(f.root, 'machine.bundle')
  await writeFile(bundlePath, a.bundle)
  const launch = async () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/host-pool-process.ts', import.meta.url)), f.root, bundlePath],
      {stdio: ['ignore', 'pipe', 'pipe']})
    const exited = once(child, 'exit'), closed = once(child, 'close'), ready = Promise.withResolvers<{hosts: HostAnnouncement[]}>()
    let output = '', error = ''
    child.stdout.on('data', bytes => {
      output += bytes
      const end = output.indexOf('\n')
      if (end >= 0) {
        try {ready.resolve(JSON.parse(output.slice(0, end)))} catch (reason) {ready.reject(reason)}
        output = output.slice(end + 1)
      }
    })
    child.stderr.on('data', bytes => {error = (error + bytes).slice(-8192)})
    child.once('error', ready.reject)
    child.once('close', () => ready.reject(new Error('Shared host closed before readiness: ' + error)))
    f.own(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await closed
    })
    const timer = setTimeout(() => ready.reject(new Error('Shared host readiness timed out: ' + error)), 30_000)
    const hosts = await ready.promise.finally(() => clearTimeout(timer))
    assert.equal(hosts.hosts.length, 2)
    const clients = await Promise.all(hosts.hosts.map((host, i) => client({ready: Promise.resolve(host)}, [a, b][i]!.token)))
    return {child, exited, clients}
  }
  const original = await launch(), receipts = []
  for (const [i, connection] of original.clients.entries()) {
    const receipt = await connection.request('/sessions', {requestId: 'original-request', input: 'private-' + i})
    assert.equal((await completed(t, connection, receipt.executionId)).outcome.content, 'private-' + i)
    receipts.push(receipt)
  }
  original.child.kill('SIGKILL')
  assert.equal((await original.exited)[1], 'SIGKILL')
  const restored = await launch()
  for (const [i, connection] of restored.clients.entries()) {
    assert.equal(connection.machineId, original.clients[i]!.machineId)
    assert.deepEqual(await connection.request('/sessions', {requestId: 'original-request', input: 'private-' + i}), receipts[i])
    assert.equal((await connection.request('/executions/' + encodeURIComponent(receipts[i].executionId))).outcome.content, 'private-' + i)
  }
  restored.child.kill('SIGTERM')
  assert.equal((await restored.exited)[0], 0)
})

for (const mode of ['opening', 'committed', 'running']) test('storage loss while ' + mode + ' joins every resident machine without a shutdown cycle', async t => {
  const f = await fixture(t), a = await f.configuration('first')
  await f.configuration('second')
  await f.pool.close()
  const bundlePath = join(f.root, 'machine.bundle')
  await writeFile(bundlePath, a.bundle)
  const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/host-pool-loss.ts', import.meta.url)), f.root, bundlePath, mode],
    {stdio: ['ignore', 'pipe', 'pipe']})
  const closed = once(child, 'close')
  f.own(async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed})
  let output = '', diagnostic = ''
  child.stdout.on('data', data => {output += data})
  child.stderr.on('data', data => {diagnostic += data})
  const timeout = setTimeout(() => {child.kill('SIGKILL')}, 8000)
  const [code, signal] = await closed.finally(() => clearTimeout(timeout))
  assert.equal(signal, null, output + diagnostic)
  assert.equal(code, 0, output + diagnostic)
  assert.ok(output.includes('"stage":"storage-loss"'), output)
  assert.ok(output.includes('"stage":"released"'), output)
  const identities = output.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(line => line.stage === 'identities').machines
  const histories = async () => {
    const storage = new FileStorePool(1, f.root)
    try {return await Promise.all(['first', 'second'].map(async name => {
      const store = new FileStore(join(f.root, name + '.sqlite'), {}, storage)
      try {return await Array.fromAsync(store.read())} finally {await store.close()}
    }))} finally {await storage.close()}
  }
  const retained = await histories()
  const restored = new HostPool(f.root, 1, 32)
  f.own(() => restored.close())
  for (const [i, name] of ['first', 'second'].entries()) {
    const use = restored.open(name, {...a, token: name.padEnd(48, '-'),
      components: {...a.components, workspace: join(f.root, name), state: join(f.root, name + '.sqlite')}})
    const endpoint = await use.ready
    assert.equal(endpoint.machineId, identities[i], 'Recovery must retain the same logical machine after failed initialization')
  }
  await restored.close()
  const reopened = await histories()
  for (let i = 0; i < retained.length; i++) assert.deepEqual(reopened[i]!.slice(0, retained[i]!.length), retained[i])
})

test('one journal shard serves independent V8 groups and a lost group cannot close its peer', async t => {
  const f = await fixture(t, {workers: 2, storageWorkers: 1})
  const workers = groupProcesses(t)
  const firstConfig = await f.configuration('first'), secondConfig = await f.configuration('second')
  // Concurrent wakes find each other's group busy, so they spread.
  const first = f.pool.open('first', firstConfig), second = f.pool.open('second', secondConfig)
  const [a, b] = await Promise.all([client(first, firstConfig.token), client(second, secondConfig.token)])
  assert.equal(new URL(a.url).origin, new URL(b.url).origin)
  assert.ok(f.pool instanceof HostPool)
  const before = await f.pool.statistics()
  assert.equal(before.groups.filter(Boolean).length, 2)
  assert.equal(before.storage.length, 1, 'The physical journal owner is independent of compute groups')
  assert.equal(before.storage[0]!.stores, 2)
  assert.equal(workers.length, 2, 'The ingress owns two shared processes, not one process per machine')
  assert.equal((await b.response('/machine', undefined, firstConfig.token)).status, 401)
  const lost = assert.rejects(first.released, /group (exited|disconnected)/i)
  const abort = new AbortController()
  t.after(() => abort.abort())
  const stream = observation(await fetch(a.url + '/resources/secrets/events', {headers: {authorization: 'Bearer ' + firstConfig.token},
    signal: AbortSignal.any([t.signal, abort.signal])}))
  await stream.next()
  const disconnected = assert.rejects(stream.next())
  const stopped = once(workers[0]!, 'close')
  workers[0]!.kill('SIGKILL')
  await stopped
  await lost
  await disconnected
  const receipt = await b.request('/sessions', {requestId: 'surviving-group', input: 'peer remains available'})
  assert.equal((await completed(t, b, receipt.executionId)).outcome.content, 'peer remains available')
  assert.equal((await a.response('/machine')).status, 404)
  await second.close()
  await assert.rejects(f.pool.close(), /cleanup is unconfirmed/)
})

test('a sleeping kernel changes compute groups without transferring its journal or repeating accepted input', async t => {
  const memberships = new Map<string, ChildProcess>()
  groupProcesses(t, (message, worker) => {if (message.kind === 'open') memberships.set(message.id, worker)})
  const f = await fixture(t, {workers: 2, storageWorkers: 1})
  assert.ok(f.pool instanceof HostPool)
  const configurations = await Promise.all(['moving', 'resident'].map(name => f.configuration(name)))
  // Concurrent wakes find each other's group busy, so they spread.
  const clients = await Promise.all(['moving', 'resident'].map((id, i) => client(f.pool.open(id, configurations[i]!), configurations[i]!.token)))
  const moving = clients[0]!, original = await moving.request('/machine')
  const receipt = await moving.request('/sessions', {requestId: 'before-move', input: 'retained through placement change'})
  const outcome = await completed(t, moving, receipt.executionId)
  const oldGroup = memberships.get('moving')!, storage = (await f.pool.statistics()).storage[0]!.worker!.processId
  assert.notStrictEqual(memberships.get('resident'), oldGroup)
  assert.equal(await f.pool.reclaim('moving'), true)
  const reopened = await moving.request('/machine')
  assert.strictEqual(memberships.get('moving'), memberships.get('resident'), 'Wake joins the live group that serves no request')
  assert.notStrictEqual(memberships.get('moving'), oldGroup)
  assert.equal(reopened.machineId, original.machineId)
  assert.equal(reopened.generation, original.generation)
  assert.equal((await f.pool.statistics()).storage[0]!.worker!.processId, storage, 'Journal ownership never follows the kernel')
  assert.deepEqual(await moving.request('/sessions', {requestId: 'before-move', input: 'retained through placement change'}), receipt)
  assert.deepEqual(await moving.request('/executions/' + encodeURIComponent(receipt.executionId)), outcome)
  assert.equal((await clients[1]!.request('/machine')).machineId, (await f.pool.get('resident')!.ready).machineId)
})

test('key protection stays with the original machine provider across worker execution and reopening', async t => {
  const f = await fixture(t, {vault: true})
  for (const name of ['first', 'second']) {
    const configuration = await f.configuration(name)
    const calls = {seal: 0, open: 0}
    const keyProtection = {id: 'test-' + name,
      async seal(bytes: Uint8Array) {assert.equal(this.id, 'test-' + name); calls.seal++; return new Uint8Array(bytes)},
      async open(bytes: Uint8Array) {assert.equal(this.id, 'test-' + name); calls.open++; return new Uint8Array(bytes)}}
    const start = {...configuration, components: {...configuration.components, keyProtection}}
    const use = f.pool.open(name, start), connection = await client(use, configuration.token)
    const snapshot = await connection.request('/resources/secrets')
    const store = snapshot.stores.find((store: any) => store.id === 'vault')
    assert.ok(store?.writable, JSON.stringify(snapshot))
    await connection.request('/resources/secrets', {action: 'create', name: 'fixture', store: store.id,
      identity: store.identity, revision: store.revision, value: 'isolated fixture secret', uses: ['fixture.destination'], hint: 'fixture'})
    assert.ok(calls.seal > 0 && calls.open > 0)
    await use.close()
    const key = JSON.parse(await readFile(configuration.components.state + '.secrets/key.sealed', 'utf8'))
    assert.equal(key.provider, keyProtection.id)
    const reopened = f.pool.open(name, start), again = await client(reopened, configuration.token)
    assert.ok((await again.request('/resources/secrets')).entries.some((reference: any) => reference.name === 'fixture'))
    await reopened.close()
  }
})

test('resource observations survive hibernation and closing one machine preserves its peer stream', async t => {
  const f = await fixture(t, {vault: true}), a = await f.configuration('stream-first'), b = await f.configuration('stream-second')
  assert.ok(f.pool instanceof HostPool)
  const first = f.pool.open('first', a), second = f.pool.open('second', b)
  const [ca, cb] = await Promise.all([client(first, a.token), client(second, b.token)])
  const aborts = [new AbortController(), new AbortController()]
  t.after(() => {for (const abort of aborts) abort.abort()})
  const streams = await Promise.all([ca, cb].map(async (connection, i) => observation(await fetch(connection.url + '/resources/secrets/events', {
    headers: {authorization: 'Bearer ' + [a.token, b.token][i]}, signal: AbortSignal.any([t.signal, aborts[i]!.signal, AbortSignal.timeout(15000)])}))))
  const initial = await Promise.all(streams.map(stream => stream.next()))
  const deadline = Date.now() + 5000
  while (!await f.pool.reclaim('first')) {assert.ok(Date.now() < deadline); await delay(10)}
  const asleep = await f.pool.statistics()
  assert.equal(asleep.sleeping, 1); assert.equal(asleep.observations, 2)
  let ended = false
  const resumed = streams[0]!.next().then(value => {ended = true; return value})
  await delay(30)
  assert.equal(ended, false, 'An idle downstream does not reconnect or wake the kernel')
  await ca.request('/machine')
  assert.equal((await resumed).done, false)
  await first.close()
  await streams[0]!.next().catch(() => {})
  const snapshot = JSON.parse(initial[1]!.value!.data), store = snapshot.stores.find((item: any) => item.available && item.writable)
  assert.ok(store)
  await cb.request('/resources/secrets', {action: 'create', name: 'peer-change', store: store.id, identity: store.identity,
    revision: store.revision, value: 'isolated observation test', uses: ['fixture.destination'], hint: 'fixture'})
  const changed = JSON.parse((await streams[1]!.next()).value!.data)
  assert.ok(changed.entries.some((entry: any) => entry.name === 'peer-change'))
  aborts[1]!.abort()
  await streams[1]!.return(undefined).catch(() => {})
  await second.close()
})

test('port observations resume from their delivered cursor after the kernel sleeps', async t => {
  const f = await fixture(t, {waiting: true}), start = await f.configuration('port-observer')
  assert.ok(f.pool instanceof HostPool)
  const use = f.pool.open('port-observer', start), c = await client(use, start.token)
  const receipt = await c.request('/sessions', {requestId: 'held-input', input: 'wait for the port'})
  await c.request('/ports/' + encodeURIComponent(receipt.executionId) + '/messages', {messages: [{id: 'before-sleep', content: 'already observed'}]})
  const abort = new AbortController()
  t.after(() => abort.abort())
  const stream = observation(await fetch(c.url + '/ports/' + encodeURIComponent(receipt.executionId) + '/events?after=0&limit=64', {
    headers: {authorization: 'Bearer ' + start.token}, signal: AbortSignal.any([t.signal, abort.signal, AbortSignal.timeout(15000)])}))
  const first = await stream.next()
  assert.equal(first.value!.id, '1')
  assert.equal(JSON.parse(first.value!.data).records[0].id, 'before-sleep')
  const deadline = Date.now() + 5000
  while (!await f.pool.reclaim('port-observer')) {assert.ok(Date.now() < deadline); await delay(10)}
  assert.equal((await f.pool.statistics()).resident, 0)
  const next = stream.next()
  await c.request('/ports/' + encodeURIComponent(receipt.executionId) + '/messages', {messages: [{id: 'after-sleep', content: 'one accepted answer'}]})
  const records: any[] = []
  let current = await next, outcome
  while (!current.done) {
    const page = JSON.parse(current.value.data)
    records.push(...page.records)
    if (page.outcome) {outcome = page.outcome; break}
    current = await stream.next()
  }
  assert.equal(outcome?.status, 'completed')
  assert.equal(outcome.content, 'one accepted answer')
  assert.equal(records.filter(record => record.id === 'after-sleep').length, 1)
  assert.equal(records.filter(record => record.id === 'before-sleep').length, 0, 'The previous activation cursor must not replay delivered records')
  assert.equal(new Set(records.map(record => record.sequence)).size, records.length)
  await stream.return(undefined)
  await use.close()
})

test('an emptied group stays idle for the idle residence and serves the next wake', async t => {
  const workers = groupProcesses(t)
  const f = await fixture(t, {idleMs: 60_000}), configuration = await f.configuration('idle-group')
  assert.ok(f.pool instanceof HostPool)
  const use = f.pool.open('idle-group', configuration), c = await client(use, configuration.token)
  assert.equal(await f.pool.reclaim('idle-group'), true)
  const idle = await f.pool.statistics()
  assert.equal(idle.resident, 0); assert.equal(idle.idleGroups, 1); assert.equal(idle.retiring, 0)
  assert.equal((await c.request('/machine')).machineId, c.machineId)
  assert.equal(workers.length, 1, 'The next wake reuses the idle process')
  assert.equal((await f.pool.statistics()).idleGroups, 0)
  // The woken Home may still be settling its first turn; it sleeps once idle.
  const deadline = Date.now() + 10_000
  while (!await f.pool.reclaim('idle-group')) {assert.ok(Date.now() < deadline); await delay(10)}
  const exited = once(workers[0]!, 'close', {signal: AbortSignal.timeout(10000)})
  await use.close()
  await exited
  assert.equal(workers.length, 1, 'A runtime without machines keeps no process')
})

test('a wake joins the empty compute group before replacing it while its journal owner stays independent', async t => {
  const workers = groupProcesses(t)
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  t.after(() => {release.resolve()})
  const f = await fixture(t), configuration = await f.configuration('handoff')
  assert.ok(f.pool instanceof HostPool)
  const c = await client(f.pool.open('handoff', configuration), configuration.token)
  assert.equal(workers.length, 1)
  const worker = workers[0]!, send = worker.send.bind(worker)
  let held = false
  t.mock.method(worker, 'send', (...args: Parameters<ChildProcess['send']>) => {
    const message = args[0] as {kind?: string}
    if (!held && message?.kind === 'shutdown') {
      held = true; entered.resolve()
      void release.promise.then(() => send(...args))
      return true
    }
    return send(...args)
  })
  assert.equal(await f.pool.reclaim('handoff'), true)
  await entered.promise
  assert.equal((await f.pool.statistics()).retiring, 1)
  const cancelled = f.pool.open('cancelled-during-release', await f.configuration('cancelled-during-release'))
  await delay(20)
  await cancelled.close()
  await assert.rejects(cancelled.ready, /closed before/)
  let completed = false
  const request = c.request('/machine').then(value => {completed = true; return value})
  await delay(20)
  assert.equal(completed, false)
  assert.equal(workers.length, 1, 'No second group may enter the old journal while release is pending')
  release.resolve()
  assert.equal((await request).machineId, c.machineId)
  assert.equal(workers.length, 2)
})

test('idle kernel reclamation releases its writer and evaluator without ending the logical machine or duplicating accepted input', async t => {
  const f = await fixture(t)
  assert.ok(f.pool instanceof HostPool)
  const start = await f.configuration('sleep'), bytes = new Uint8Array(start.bundle)
  const use = f.pool.open('sleep', {...start, bundle: bytes})
  bytes.fill(0)
  const c = await client(use, start.token)
  const peerConfig = await f.configuration('sleep-peer'), peer = f.pool.open('sleep-peer', peerConfig)
  await peer.ready
  assert.equal((await f.pool.statistics()).artifacts.count, 1, 'Identical retained source is owned once across machines')
  assert.equal(await f.pool.reclaim('sleep-peer'), true)
  let ended = false
  void use.closed.finally(() => {ended = true}).catch(() => {})
  const original = await c.request('/machine')
  const receipt = await c.request('/sessions', {requestId: 'original-input', input: 'retained content'})
  const result = await completed(t, c, receipt.executionId)
  for (let i = 0; i < 3; i++) {
    assert.equal(await f.pool.reclaim('sleep'), true)
    const idle = await f.pool.statistics()
    assert.equal(idle.machines, 2); assert.equal(idle.resident, 0); assert.equal(idle.sleeping, 2)
    assert.equal(idle.artifacts.count, 1)
    const collision = f.pool.open('sleep-collision', start)
    await assert.rejects(collision.ready, /already owned/)
    await collision.released
    assert.equal(idle.code.uses, 0)
    assert.equal(idle.storage.reduce((sum, worker) => sum + worker.stores, 0), 0)
    assert.equal(ended, false)
    const replies = await Promise.all(Array.from({length: 8}, () => c.request('/sessions', {requestId: 'original-input', input: 'retained content'})))
    for (const reply of replies) assert.deepEqual(reply, receipt)
    assert.deepEqual(await c.request('/executions/' + encodeURIComponent(receipt.executionId)), result)
    const current = await c.request('/machine')
    assert.equal(current.machineId, original.machineId); assert.equal(current.generation, original.generation)
  }
  await use.close()
  assert.equal(ended, true)
  await peer.close()
  assert.equal((await f.pool.statistics()).artifacts.count, 0)
})

test('the resident bound returns the least recently used idle machine to sleep before another kernel starts', async t => {
  const f = await fixture(t, {idleMs: 60_000, residentLimit: 2})
  assert.ok(f.pool instanceof HostPool)
  const machines = []
  for (const name of ['bound-first', 'bound-second', 'bound-third']) {
    const start = await f.configuration(name)
    machines.push(await client(f.pool.open(name, start), start.token))
  }
  const [first, second, third] = machines as [Awaited<ReturnType<typeof client>>, Awaited<ReturnType<typeof client>>, Awaited<ReturnType<typeof client>>]
  let statistics = await f.pool.statistics()
  assert.equal(statistics.resident, 2); assert.equal(statistics.sleeping, 1, 'The earliest idle machine slept for the third')
  assert.equal((await third.request('/machine')).machineId, third.machineId)
  assert.equal((await first.request('/machine')).machineId, first.machineId, 'A sleeping machine wakes with its original identity')
  statistics = await f.pool.statistics()
  assert.equal(statistics.resident, 2); assert.equal(statistics.sleeping, 1)
  assert.equal((await second.request('/machine')).machineId, second.machineId)
  assert.equal((await f.pool.statistics()).resident, 2)
})

test('shared ingress wakes one idle activation for concurrent requests and keeps peer identities independent', async t => {
  const opened: ChildProcess[] = [], workers = groupProcesses(t, (message, worker) => {if (message.kind === 'open') opened.push(worker)})
  const f = await fixture(t, {workers: 2, idleMs: 100})
  const first = await f.configuration('sleep-first'), second = await f.configuration('sleep-second')
  const a = await client(f.pool.open('first', first), first.token), b = await client(f.pool.open('second', second), second.token)
  assert.ok(f.pool instanceof HostPool)
  const until = performance.now() + 10000
  for (;;) {
    const stats = await f.pool.statistics()
    if (stats.resident === 0 && stats.retiring === 0 && stats.idleGroups === 0) break
    assert.ok(performance.now() < until, 'Both idle kernels and their emptied groups must release their resident state')
    await delay(20)
  }
  const count = workers.length, prepared = workers.filter(worker => worker.exitCode === null)
  assert.ok(opened.every(worker => worker.exitCode !== null), 'An empty group must actually exit after its idle residence, releasing its address space')
  assert.equal(prepared.length, 1, 'One fresh process waits for the next wake instead of a retained heap')
  assert.equal((await a.response('/machine', undefined, second.token)).status, 401)
  assert.equal((await fetch(a.url + '/machine', {headers: {authorization: 'Bearer ' + first.token, origin: 'https://untrusted.example'}})).status, 403)
  assert.equal((await fetch(a.url + '/machine', {method: 'OPTIONS', headers: {origin: new URL(a.url).origin,
    'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization'}})).status, 204)
  assert.equal(workers.length, count, 'Unauthorized traffic and CORS preflight must not activate a kernel')
  assert.equal((await f.pool.statistics()).resident, 0)
  const responses = await Promise.all(Array.from({length: 8}, () => a.request('/sessions', {requestId: 'after-idle', input: 'same input'})))
  assert.equal(opened.at(-1), prepared[0], 'Concurrent wake requests share the one prepared group')
  assert.ok(workers.length <= count + 1, 'At most one next process is prepared while a compute slot is free')
  for (const response of responses) assert.deepEqual(response, responses[0])
  assert.equal((await completed(t, a, responses[0].executionId)).outcome.content, 'same input')
  assert.equal((await a.request('/machine')).machineId, a.machineId)
  assert.equal((await b.request('/machine')).machineId, b.machineId)
})

test('a sleeping schedule can be inspected after restart without recreating its kernel', async t => {
  const groups = groupProcesses(t)
  const f = await fixture(t, {resident: true, schedules: true})
  assert.ok(f.pool instanceof ResidentHosts)
  const start = await f.configuration('sleeping'), connection = await client(f.pool.open('sleeping', start), start.token)
  const prepared = (await connection.request('/preparations')).items.find((item: any) => item.installation.exports.some((entry: any) => entry.name === 'echo'))
  const at = Date.now() + 120000
  await connection.request('/resources/schedules', {action: 'create', requestId: 'durable-wake', configuration: {
    name: 'Wake later', root: prepared.root, entry: 'echo', input: 'later', start: at,
    missed: 'latest', maxRuns: 1, limits: {calls: 0, steps: 8, concurrency: 1, timeout: 10000}}})
  assert.deepEqual(await f.pool.reclaim('sleeping'), {wakeAt: at})
  await f.pool.close()
  const restored = new HostPool(f.root, 1, 32); f.own(() => restored.close())
  const sleeping = restored.open('same-machine', {...start, token: start.token + '-changed'})
  assert.equal((await sleeping.ready).machineId, connection.machineId)
  assert.equal(groups.length, 0, 'A checkpoint is inspected without creating a compute process')
  assert.equal((await restored.statistics()).machines, 1)
  assert.equal((await restored.statistics()).code.uses, 0)
  await sleeping.close()
  const active = restored.open('changed-configuration', {...start, components: {...start.components, environment: {CHANGED: '1'}}})
  assert.equal((await active.ready).machineId, connection.machineId)
  assert.equal(groups.length, 1, 'A changed configuration must perform ordinary initialization')
  await active.close()
  const uncheckpointed = restored.open('uncheckpointed', start)
  assert.equal((await uncheckpointed.ready).machineId, connection.machineId)
  assert.equal(groups.length, 2, 'An activation which did not hibernate cannot leave a valid sleep hint')
})

test('restarting the pool restores a sleeping machine and its due timer without booting a kernel', async t => {
  const groups = groupProcesses(t)
  const f = await fixture(t, {schedules: true})
  assert.ok(f.pool instanceof HostPool)
  const start = await f.configuration('restart-scheduled'), connection = await client(f.pool.open('original', start), start.token)
  const prepared = (await connection.request('/preparations')).items.find((item: any) => item.installation.exports.some((entry: any) => entry.name === 'echo'))
  const at = Date.now() + 3500
  const schedule = await connection.request('/resources/schedules', {action: 'create', requestId: 'restart-timer', configuration: {
    name: 'Wake after restart', root: prepared.root, entry: 'echo', input: 'exactly once after restart', start: at,
    missed: 'latest', maxRuns: 1, limits: {calls: 0, steps: 8, concurrency: 1, timeout: 10000}}})
  assert.equal(await f.pool.reclaim('original'), true)
  await f.pool.close()
  const previousGroups = groups.length
  const restored = new HostPool(f.root, 1, 32)
  f.own(() => restored.close())
  const token = start.token + '-new'
  const endpoint = await restored.open('restored', {...start, token}).ready
  assert.equal(endpoint.machineId, connection.machineId)
  assert.equal(groups.length, previousGroups, 'Restoring a sleeping machine does not start a compute process')
  assert.equal((await restored.statistics()).resident, 0, 'Idle collection is disabled; restored readiness must not boot a kernel')
  assert.equal((await fetch(endpoint.url + '/machine', {headers: {authorization: 'Bearer ' + start.token}})).status, 401)
  assert.equal((await restored.statistics()).resident, 0, 'A previous ingress token cannot wake the restored machine')
  const deadline = at + 10000
  while (!(await restored.statistics()).resident) {
    assert.ok(Date.now() < deadline, 'The retained deadline must wake the machine without a client request')
    await delay(20)
  }
  const resumed = await client({ready: Promise.resolve(endpoint)}, token)
  let occurrence
  for (;;) {
    occurrence = (await resumed.request('/resources/schedules')).items.find((item: any) => item.id === schedule.id)
    if (occurrence.runs === 1) break
    assert.ok(Date.now() < deadline); await delay(20)
  }
  assert.equal((await completed(t, resumed, occurrence.executionId)).outcome.content, 'exactly once after restart')
  assert.equal(await restored.reclaim('restored'), true)
})

test('a sleeping machine cannot retire a source still in flight to its waking peer', async t => {
  const f = await fixture(t)
  assert.ok(f.pool instanceof HostPool)
  const a = await f.configuration('restore-first'), b = await f.configuration('restore-second')
  const left = await client(f.pool.open('first', a), a.token), right = await client(f.pool.open('second', b), b.token)
  assert.deepEqual(await Promise.all([f.pool.reclaim('first'), f.pool.reclaim('second')]), [true, true])
  await f.pool.close()
  const prototype = ChildProcess.prototype as ChildProcess & {spawn(options: unknown): unknown}
  const spawn = prototype.spawn, arrived = Promise.withResolvers<void>()
  let deliver: (() => void) | undefined, deferred = false
  t.mock.method(prototype, 'spawn', function(this: ChildProcess, options: unknown) {
    const result = spawn.call(this, options)
    if (this.send) {
      const send = this.send
      t.mock.method(this, 'send', function(this: ChildProcess, ...args: Parameters<ChildProcess['send']>) {
        const message = args[0] as {kind?: string; id?: string}
        if (!deferred && message.kind === 'open' && message.id === 'delayed') {
          deferred = true
          deliver = () => {deliver = undefined; send.apply(this, args)}
          arrived.resolve()
          return true
        }
        return send.apply(this, args)
      })
    }
    return result
  })
  const pool = new HostPool(f.root, 1, 32); f.own(() => pool.close())
  const first = pool.open('first', a), second = pool.open('delayed', b)
  assert.equal((await first.ready).machineId, left.machineId)
  assert.equal((await second.ready).machineId, right.machineId)
  const timeout = setTimeout(() => arrived.reject(new Error('Peer source transfer was not observed')), 10000)
  const wakingFirst = client(first, a.token).then(async connection => {await connection.request('/machine'); return connection})
  const wakingSecond = client(second, b.token).then(async connection => {await connection.request('/machine'); return connection})
  try {
    await arrived.promise
    const activeFirst = await wakingFirst
    const until = Date.now() + 5000
    while (!await pool.reclaim('first')) {assert.ok(Date.now() < until); await delay(10)}
    deliver!()
    assert.equal(activeFirst.machineId, left.machineId)
    assert.equal((await wakingSecond).machineId, right.machineId)
    assert.equal((await pool.statistics()).resident, 1)
  } finally {clearTimeout(timeout); deliver?.()}
})

test('closing a queued restore never opens its journal and an active inspection retains release ownership', async t => {
  const f = await fixture(t)
  assert.ok(f.pool instanceof HostPool)
  const a = await f.configuration('inspection-a'), b = await f.configuration('inspection-b')
  const first = f.pool.open('seed-a', a), second = f.pool.open('seed-b', b)
  await Promise.all([first.ready, second.ready])
  const until = Date.now() + 5000
  for (const id of ['seed-a', 'seed-b']) while (!await f.pool.reclaim(id)) {assert.ok(Date.now() < until); await delay(10)}
  await f.pool.close()
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), opened: string[] = []
  const open = FileStorePool.prototype.open
  t.mock.method(FileStorePool.prototype, 'open', function(this: FileStorePool, path: string, options?: StoreOptions) {
    const store = open.call(this, path, options)
    if (!options?.checkpointOnly) return store
    opened.push(path)
    return {...store, request: async (operation: Parameters<typeof store.request>[0]) => {
      if (path === a.components.state && operation.operation === 'checkpoint') {entered.resolve(); await release.promise}
      return store.request(operation)
    }}
  })
  const restored = new HostPool(f.root, 1, 1); f.own(() => restored.close()); t.after(() => release.resolve())
  const pending = restored.open('pending', a), queued = restored.open('queued', b)
  try {
    await entered.promise
    assert.deepEqual((await restored.statistics()).restoring, {active: 1, queued: 1})
    await queued.close()
    await assert.rejects(queued.ready, /closed before/)
    let released = false
    const closing = pending.close().then(() => {released = true})
    await delay(10)
    assert.equal(released, false, 'Release must join the outstanding checkpoint read')
    release.resolve(); await closing
    assert.deepEqual(opened, [a.components.state])
    assert.equal((await restored.statistics()).resident, 0)
  } finally {release.resolve()}
})

test('a retained schedule wakes its sleeping kernel without an incoming request and keeps the original occurrence receipt', async t => {
  const f = await fixture(t, {schedules: true})
  assert.ok(f.pool instanceof HostPool)
  const start = await f.configuration('scheduled'), c = await client(f.pool.open('scheduled', start), start.token)
  const prepared = (await c.request('/preparations')).items.find((item: any) => item.installation.exports.some((entry: any) => entry.name === 'echo'))
  assert.ok(prepared)
  const at = Date.now() + 1500
  const schedule = await c.request('/resources/schedules', {action: 'create', requestId: 'scheduled-wake', configuration: {
    name: 'Wake once', root: prepared.root, entry: 'echo', input: 'scheduled content', start: at,
    missed: 'latest', maxRuns: 1, limits: {calls: 0, steps: 8, concurrency: 1, timeout: 10000}}})
  assert.equal(await f.pool.reclaim('scheduled'), true)
  assert.equal((await f.pool.statistics()).resident, 0)
  const deadline = at + 10000
  while (!(await f.pool.statistics()).resident) {
    assert.ok(Date.now() < deadline, 'The shared wake timer must restore the kernel without HTTP traffic')
    await delay(20)
  }
  let occurrence
  for (;;) {
    occurrence = (await c.request('/resources/schedules')).items.find((item: any) => item.id === schedule.id)
    if (occurrence.runs === 1) break
    assert.ok(Date.now() < deadline)
    await delay(20)
  }
  assert.equal((await completed(t, c, occurrence.executionId)).outcome.content, 'scheduled content')
  assert.equal(await f.pool.reclaim('scheduled'), true)
  const restored = (await c.request('/resources/schedules')).items.find((item: any) => item.id === schedule.id)
  assert.equal(restored.runs, 1); assert.equal(restored.executionId, occurrence.executionId)
})

test('a blocked automatic transition cannot hold the due work of an independent process group', async t => {
  const memberships = new Map<string, ChildProcess>()
  const workers = groupProcesses(t, (message, worker) => {if (message.kind === 'open') memberships.set(message.id, worker)})
  const f = await fixture(t, {workers: 2, idleMs: 1000})
  assert.ok(f.pool instanceof HostPool)
  const [first, second, third] = await Promise.all(['independent-first', 'independent-second', 'same-group'].map(name => f.configuration(name)))
  const uses = [f.pool.open('independent-first', first!), f.pool.open('independent-second', second!), f.pool.open('same-group', third!)]
  await Promise.all(uses.map(use => use.ready))
  assert.equal(workers.length, 2)
  const entered = Promise.withResolvers<void>(), independent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const owners = ['independent-first', 'independent-second', 'same-group'].map(name => memberships.get(name))
  assert.ok(owners.every(Boolean)); assert.equal(new Set(owners).size, 2)
  const next = Promise.withResolvers<void>(), blocked = workers.find(worker => owners.filter(owner => owner === worker).length === 2)!
  assert.ok(blocked, 'Select the actual shared compute group independently of journal placement')
  let blockedRequests = 0
  for (const worker of workers) {
    const send = worker.send.bind(worker)
    t.mock.method(worker, 'send', (...args: Parameters<ChildProcess['send']>) => {
      if ((args[0] as {kind?: string})?.kind === 'reclaim') {
        if (worker === blocked) {
          if (++blockedRequests === 1) {
            entered.resolve()
            void release.promise.then(() => send(...args))
            return true
          }
          next.resolve()
        }
        if (worker !== blocked) independent.resolve()
      }
      return send(...args)
    })
  }
  const deadline = delay(5000, undefined, {signal: t.signal}).then(() => {throw new Error('Independent residency work waited for the blocked group')})
  try {
    await Promise.race([entered.promise, deadline])
    await Promise.race([independent.promise, deadline])
    assert.equal(blockedRequests, 1, 'A group admits only one automatic transition while its previous one is pending')
    assert.equal(new Set(memberships.values()).size, 2, 'Maintenance opens no machine in another process group')
  } finally {release.resolve()}
  await Promise.race([next.promise, deadline])
})

test('automatic residency maintenance does not enumerate the logical machine inventory', async t => {
  const workers = groupProcesses(t), f = await fixture(t, {idleMs: 1000})
  assert.ok(f.pool instanceof HostPool)
  let inventory: Map<unknown, unknown> | undefined
  const set = Map.prototype.set
  const capture = t.mock.method(Map.prototype, 'set', function(this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (value && typeof value === 'object' && 'lastUsed' in value && 'use' in value && 'wakeAt' in value) inventory = this
    return set.call(this, key, value)
  })
  const first = await f.configuration('inventory-first'), second = await f.configuration('inventory-second')
  const uses = [f.pool.open('inventory-first', first), f.pool.open('inventory-second', second)]
  capture.mock.restore()
  await Promise.all(uses.map(use => use.ready))
  assert.ok(inventory)
  assert.equal(await f.pool.reclaim('inventory-first'), true)
  assert.equal(workers.length, 1)
  const exited = once(workers[0]!, 'close', {signal: AbortSignal.timeout(10000)})
  const scan = t.mock.method(inventory, 'values', () => {throw new Error('Residency performed a full inventory scan')})
  try {await exited} finally {scan.mock.restore()}
  assert.equal((await f.pool.statistics()).sleeping, 2)
})

test('an idle application client observes its machine without periodic inventory reads or a resident kernel', async t => {
  const f = await fixture(t, {idleMs: 200}), start = await f.configuration('idle-client')
  assert.ok(f.pool instanceof HostPool)
  const use = f.pool.open('idle-client', start), endpoint = await use.ready
  const paths: string[] = []
  const api = new Api({url: new URL(endpoint.url).origin, token: start.token}, (url, init) => {
    const value = new URL(String(url))
    paths.push(value.pathname)
    return fetch(endpoint.url + value.pathname + value.search, init)
  })
  const client = new Client(api, {read: async () => null, write: async () => {}}, randomUUID)
  t.after(() => client.close())
  await client.connect()
  assert.equal(client.snapshot().status, 'connected')
  const deadline = Date.now() + 10000
  while ((await f.pool.statistics()).resident) {assert.ok(Date.now() < deadline); await delay(20)}
  const before = paths.length
  await delay(1600)
  assert.equal(paths.length, before, 'The idle client must not poll machine, session or resource inventories')
  assert.ok(paths.includes('/observations'))
  assert.equal((await f.pool.statistics()).resident, 0)
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().machineId, endpoint.machineId)
})
