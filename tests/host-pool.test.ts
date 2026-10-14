import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {HostPool, type HostUse} from '../composition/host-pool.ts'
import {buildAssembly} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import type {HostAnnouncement} from '../composition/run-host.ts'
import {Host} from '../composition/host.ts'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-pool-')), source = join(root, 'echo')
  let owned: HostPool | undefined
  const children: (() => Promise<void>)[] = []
  t.after(async () => {
    try {await Promise.all(children.map(close => close())); await owned?.close().catch(() => {})}
    finally {await rm(root, {recursive: true, force: true})}
  })
  await mkdir(source)
  await writeFile(join(source, 'package.yaml'), 'kind: agent\nname: test/echo\nversion: "1"\ntitle: Echo\ndescription: Retain the supplied input.\nentry: echo\n')
  await writeFile(join(source, 'echo.md'), '---\nname: echo\ndescription: Return the supplied input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n---\nexport default input => input\n')
  const declaration = join(root, 'assembly.yaml')
  await writeFile(declaration, 'capabilities: []\npackages: {test/echo: {version: "1", source: ./echo/package.yaml}}\nentry: test/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
  const bundle = await buildAssembly(declaration), pool = new HostPool(root, 1, 32)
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

test('ordinary machine hosts share a process and evaluator while retaining independent HTTP authority and durable identity', async t => {
  const f = await fixture(t), a = await f.configuration('first'), b = await f.configuration('second')
  const first = f.pool.open('first', a), second = f.pool.open('second', b)
  const [ca, cb] = await Promise.all([client(first, a.token), client(second, b.token)])
  assert.notEqual(ca.machineId, cb.machineId)
  assert.notEqual(ca.url, cb.url)
  assert.equal(new URL(ca.url).origin, new URL(cb.url).origin, 'Both machines must use the same physical listener')
  assert.equal((await cb.response('/machine', undefined, a.token)).status, 401)
  const ra = await ca.request('/executions', {requestId: 'same-request', input: 'first private value'})
  const rb = await cb.request('/executions', {requestId: 'same-request', input: 'second private value'})
  assert.notEqual(ra.executionId, rb.executionId)
  assert.equal((await completed(t, ca, ra.executionId)).outcome.content, 'first private value')
  assert.equal((await completed(t, cb, rb.executionId)).outcome.content, 'second private value')
  assert.equal((await cb.response('/executions/' + encodeURIComponent(ra.executionId))).status, 404)
  await first.close()
  assert.equal(f.pool.get('first'), undefined)
  assert.equal((await cb.request('/machine')).machineId, cb.machineId)
  const restored = f.pool.open('first-restored', a), cr = await client(restored, a.token)
  assert.equal(cr.machineId, ca.machineId)
  assert.deepEqual(await cr.request('/executions', {requestId: 'same-request', input: 'first private value'}), ra)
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
  assert.equal(f.pool.get('collision'), collision)
  assert.throws(() => f.pool.open('collision', b), /already owned/)
  assert.deepEqual(await ca.request('/machine'), before)
  const receipt = await cb.request('/executions', {requestId: 'after-neighbor-failure', input: 'still available'})
  assert.equal((await completed(t, cb, receipt.executionId)).outcome.content, 'still available')
  await Promise.all([first.close(), peer.close()])
  await assert.rejects(f.pool.close(), /cleanup is unconfirmed/)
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
  const c = await client(peer, good.token)
  assert.equal((await c.request('/machine')).machineId, c.machineId)
  await peer.close()
  await assert.rejects(f.pool.close(), /cleanup is unconfirmed/)
})

test('a failed handler attachment with confirmed cleanup can reopen without stopping its neighbor', async t => {
  const f = await fixture(t), bad = await f.configuration('occupied'), good = await f.configuration('neighbor')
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
    const receipt = await c.request('/executions', {requestId: 'after-port-failure', input: 'available'})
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
  const receipt = await connection.request('/executions', {requestId: 'after-interrupted-open', input: 'recovered'})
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
    const receipt = await connection.request('/executions', {requestId: 'original-request', input: 'private-' + i})
    assert.equal((await completed(t, connection, receipt.executionId)).outcome.content, 'private-' + i)
    receipts.push(receipt)
  }
  original.child.kill('SIGKILL')
  assert.equal((await original.exited)[1], 'SIGKILL')
  const restored = await launch()
  for (const [i, connection] of restored.clients.entries()) {
    assert.equal(connection.machineId, original.clients[i]!.machineId)
    assert.deepEqual(await connection.request('/executions', {requestId: 'original-request', input: 'private-' + i}), receipts[i])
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
