import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {FileStorePool, type StoreConnection} from '../adapters/stores/pool.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {History} from '../machine/history/history.ts'
import {address} from '../machine/memory/value.ts'
import {Agent, createServer, request as httpRequest} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {readStoreJSON, type StoreEndpoint} from '../adapters/stores/transport.ts'
import {HostStorage, HostStorageClient, type StorageRequest} from '../composition/host-storage.ts'

test('an idle journal connection stays its client\'s to reuse past the server default keep-alive window', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-idle-')), pool = new FileStorePool(1, root, 256, true), path = join(root, 'a.sqlite')
  const server = new HostStorage(pool, candidate => candidate === path), endpoints: StoreEndpoint[] = []
  const client = new HostStorageClient(message => {
    void server.receive(message).then(reply => {if (reply.endpoint) endpoints.push(reply.endpoint); client.receive(reply)})
  })
  const agent = new Agent({keepAlive: true, maxSockets: 1})
  const history = await History.open(new FileStore(path, {}, client), () => 'idle')
  t.after(async () => {
    agent.destroy(); await history.close(); await client.close(); await server.close(); await pool.close()
    await rm(root, {recursive: true, force: true})
  })
  const endpoint = endpoints[0]!, store = Number(endpoint.url.split('/').at(-1))
  const read = () => new Promise<boolean>((resolve, reject) => {
    const sent = httpRequest(endpoint.url, {method: 'POST', agent, headers: {'content-type': 'application/json', authorization: 'Bearer ' + endpoint.token}}, response => {
      assert.equal(response.statusCode, 200); response.resume(); response.once('end', () => resolve(sent.reusedSocket))
    })
    sent.once('error', reject)
    sent.end(JSON.stringify({operation: 'read', after: -1, store}))
  })
  assert.equal(await read(), false)
  // A five-second server keep-alive closes the idle socket within a further
  // second (Node 24 adds a one-second buffer); wait past both.
  await delay(7000)
  assert.equal(await read(), true, 'The journal owner never closes an idle client connection under it')
})

test('compute groups share a physical journal owner while retaining exact namespace authority', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-journals-')), pool = new FileStorePool(1, root, 256, true)
  const a = join(root, 'a.sqlite'), b = join(root, 'b.sqlite')
  const servers: HostStorage[] = [], clients: HostStorageClient[] = [], histories: History[] = []
  const commands: string[] = [], endpoints: StoreEndpoint[] = []
  const group = (path: string) => {
    const server = new HostStorage(pool, candidate => candidate === path)
    const client = new HostStorageClient(message => {
      commands.push(message.operation)
      void server.receive(message).then(reply => {if (reply.endpoint) endpoints.push(reply.endpoint); client.receive(reply)})
    })
    servers.push(server); clients.push(client)
    return client
  }
  t.after(async () => {
    await Promise.allSettled(histories.map(history => history.close()))
    await Promise.allSettled(clients.map(client => client.close()))
    await Promise.all(servers.map(server => server.close()))
    await pool.close(); await rm(root, {recursive: true, force: true})
  })
  const first = group(a), second = group(b)
  const [ha, hb] = await Promise.all([
    History.open(new FileStore(a, {}, first), () => 'first'),
    History.open(new FileStore(b, {}, second), () => 'second'),
  ])
  histories.push(ha, hb)
  await Promise.all([ha.commit(1, [{type: 'first'}], ['first-private']), hb.commit(1, [{type: 'second'}], ['second-private'])])
  assert.equal(await ha.value(address('first-private')), 'first-private')
  await assert.rejects(ha.value(address('second-private')), /Unknown/)
  assert.deepEqual(commands, ['open', 'open'], 'Data operations never cross the coordinator')
  assert.equal((await fetch(endpoints[1]!.url, {method: 'POST', headers: {authorization: 'Bearer ' + endpoints[0]!.token}})).status, 404)
  const headers = {'content-type': 'application/json', authorization: 'Bearer ' + endpoints[0]!.token}
  assert.equal((await fetch(endpoints[0]!.url, {method: 'POST', headers, body: '{"operation":"close"}'})).status, 400)
  const own = await (await fetch(endpoints[0]!.url, {method: 'POST', headers,
    body: JSON.stringify({operation: 'read', after: -1, store: Number(endpoints[1]!.url.split('/').at(-1))})})).json()
  assert.equal(JSON.parse(own.records[0].record).commit.machineId, 'first')
  const foreign = new FileStore(b, {}, first)
  await assert.rejects(Array.fromAsync(foreign.read()), /does not belong/)
  await foreign.close()
  const stats = await pool.statistics()
  assert.equal(stats.length, 1)
  assert.equal(stats[0]!.stores, 2)
  await ha.close(); await first.close(); await servers[0]!.close()
  await hb.commit(2, [{type: 'peer'}], ['peer-survives'])
  assert.equal(await hb.value(address('peer-survives')), 'peer-survives')
  const reopened = await History.open(new FileStore(a, {}, group(a)), () => assert.fail('Original identity must survive'))
  histories.push(reopened)
  assert.equal(reopened.machineId, 'first')
  assert.equal(await reopened.value(address('first-private')), 'first-private')
})

test('group loss during endpoint acquisition joins the original namespace owner', async () => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let acquisitions = 0, releases = 0
  const connection: StoreConnection = {
    async request() {throw new Error('Data cannot traverse the coordinator')},
    async endpoint() {acquisitions++; entered.resolve(); await finish.promise; return {url: 'http://127.0.0.1:9/stores/1', token: 'private'}},
    async close() {releases++},
  }
  const server = new HostStorage({open: () => connection}, path => path === '/original')
  const opening = server.receive({kind: 'storage', request: 1, store: 1, operation: 'open', path: '/original', options: {}})
  await entered.promise
  const closed = server.close()
  assert.equal(releases, 0)
  const late = await server.receive({kind: 'storage', request: 3, store: 2, operation: 'open', path: '/original', options: {}})
  assert.match(late.error!, /closing/)
  finish.resolve(); await opening; await closed
  assert.equal(releases, 1); assert.equal(acquisitions, 1)
})

test('storage close joins direct requests admitted before endpoint acknowledgement and rejects later commands', async t => {
  const opening = Promise.withResolvers<void>(), requests: StorageRequest[] = []
  let reads = 0
  const server = createServer((request, response) => {
    request.resume(); reads++
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({id: 1, store: 1, records: []}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  t.after(() => {server.closeAllConnections(); server.close()})
  const client = new HostStorageClient(message => {
    requests.push(message)
    const respond = () => client.receive({kind: 'storage-result', request: message.request,
      ...(message.operation === 'open' ? {endpoint: {url, token: 'private'}} : {})})
    if (message.operation === 'open') void opening.promise.then(respond)
    else queueMicrotask(respond)
  })
  const store = client.open('/original'), reading = store.request({operation: 'read', after: -1}), closing = store.close()
  await assert.rejects(store.request({operation: 'read', after: -1}), /closing/)
  assert.deepEqual(requests.map(request => request.operation), ['open'])
  opening.resolve(); await reading; await closing; await client.close()
  assert.deepEqual(requests.map(request => request.operation), ['open', 'close'])
  assert.equal(reads, 1)
})

test('loss of the storage owner cannot fabricate a successful release acknowledgement', async () => {
  let original: StorageRequest | undefined
  const client = new HostStorageClient(message => {original = message})
  const store = client.open('/original')
  client.receive({kind: 'storage-result', request: original!.request, endpoint: {url: 'http://127.0.0.1:9/stores/1', token: 'private'}})
  const read = store.request({operation: 'read', after: -1})
  client.disconnect()
  await assert.rejects(read)
  await assert.rejects(store.close(), /disconnected/)
})

test('an empty journal error remains a failed operation', async t => {
  const server = createServer((request, response) => {
    request.resume(); response.writeHead(200, {'content-type': 'application/json'}).end('{"id":1,"store":1,"error":""}')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  const client = new HostStorageClient(message => queueMicrotask(() => client.receive({kind: 'storage-result', request: message.request,
    ...(message.operation === 'open' ? {endpoint: {url, token: 'private'}} : {})})))
  t.after(async () => {await client.close(); server.closeAllConnections(); server.close()})
  const store = client.open('/original')
  await assert.rejects(store.request({operation: 'read', after: -1}), error => error instanceof Error && error.message === '')
})

test('direct storage preserves one connection order while independent machines continue', {timeout: 5000}, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const seen: string[] = []
  const server = createServer((request, response) => {
    void (async () => {
      const value = await readStoreJSON(request) as {after: number}
      const key = request.url + ':' + value.after
      seen.push(key)
      if (key === '/a:1') {entered.resolve(); await release.promise}
      response.writeHead(200, {'content-type': 'application/json'}).end('{"id":1,"store":1,"records":[]}')
    })().catch(() => response.destroy())
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  const client = new HostStorageClient(message => queueMicrotask(() => client.receive({kind: 'storage-result', request: message.request,
    ...(message.operation === 'open' ? {endpoint: {url: origin + message.path, token: 'private'}} : {})})))
  t.after(async () => {release.resolve(); await client.close(); server.closeAllConnections(); server.close()})
  const a = client.open('/a'), b = client.open('/b')
  const first = a.request({operation: 'read', after: 1}), second = a.request({operation: 'read', after: 2})
  await entered.promise
  await b.request({operation: 'read', after: 3})
  assert.deepEqual(seen, ['/a:1', '/b:3'])
  release.resolve(); await Promise.all([first, second])
  assert.deepEqual(seen, ['/a:1', '/b:3', '/a:2'])
})

test('a disconnected partial request releases direct admission without closing the journal', {timeout: 5000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-direct-admission-')), pool = new FileStorePool(1, root, 1, true)
  const store = pool.open(join(root, 'machine.sqlite')), endpoint = await store.endpoint!()
  const headers = {'content-type': 'application/json', authorization: 'Bearer ' + endpoint.token}
  const partial = httpRequest(endpoint.url, {method: 'POST', headers: {...headers, 'content-length': '1000'}})
  partial.on('error', () => {})
  const closed = new Promise<void>(resolve => partial.once('close', resolve))
  t.after(async () => {partial.destroy(); await store.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  partial.write('{"operation":')
  const deadline = Date.now() + 2000
  const probe = () => fetch(endpoint.url, {method: 'POST', headers, body: '{"operation":"read","after":-1}'})
  for (;;) {
    const response = await probe(); await response.arrayBuffer()
    if (response.status === 503) break
    assert.equal(response.status, 200); assert.ok(Date.now() < deadline)
  }
  partial.destroy(); await closed
  for (;;) {
    const response = await probe()
    if (response.status === 200) {assert.deepEqual((await response.json()).records, []); break}
    await response.arrayBuffer(); assert.equal(response.status, 503); assert.ok(Date.now() < deadline)
  }
})

test('a lost direct response preserves the committed write and cannot replay it on the failed connection', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-direct-journal-')), pool = new FileStorePool(1, root, 256, true)
  const path = join(root, 'machine.sqlite')
  let endpoint: StoreEndpoint, armed = false, writes = 0
  const proxy = createServer((request, response) => {
    void (async () => {
      const value = await readStoreJSON(request)
      const upstream = await fetch(endpoint.url, {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + endpoint.token}, body: JSON.stringify(value)})
      const text = await upstream.text()
      if (armed && (value as {operation: string}).operation === 'append') {
        assert.equal(upstream.status, 200); assert.equal(JSON.parse(text).error, undefined)
        writes++; response.destroy(); return
      }
      response.writeHead(upstream.status, {'content-type': 'application/json'}).end(text)
    })().catch(() => response.destroy())
  })
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const server = new HostStorage({open(path, options) {
    const connection = pool.open(path, options)
    return {...connection, endpoint: async () => {
      endpoint = await connection.endpoint!()
      return {...endpoint, url: 'http://127.0.0.1:' + (proxy.address() as {port: number}).port}
    }}
  }}, candidate => candidate === path)
  const client = new HostStorageClient(message => {void server.receive(message).then(reply => client.receive(reply))})
  let restored: History | undefined
  const history = await History.open(new FileStore(path, {}, client), () => 'original')
  t.after(async () => {
    await history.close().catch(() => {}); await client.close(); await server.close()
    await restored?.close(); await pool.close(); proxy.closeAllConnections(); proxy.close()
    await rm(root, {recursive: true, force: true})
  })
  armed = true
  await assert.rejects(history.commit(1, [{type: 'original'}], ['saved once']))
  await assert.rejects(history.commit(1, [{type: 'repeated'}], ['saved twice']))
  await history.close().catch(() => {}); await client.close(); await server.close()
  restored = await History.open(new FileStore(path, {}, pool), () => assert.fail('Committed identity must survive'))
  assert.equal(restored.revision, 2)
  assert.equal(await restored.value(address('saved once')), 'saved once')
  await assert.rejects(restored.value(address('saved twice')), /Unknown/)
  assert.equal(writes, 1)
})

test('a snapshot crosses the journal endpoint as raw bytes and returns unchanged', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-snapshot-')), pool = new FileStorePool(1, root, 256, true), path = join(root, 'a.sqlite')
  const server = new HostStorage(pool, candidate => candidate === path)
  const client = new HostStorageClient(message => {void server.receive(message).then(reply => client.receive(reply))})
  const store = new FileStore(path, {}, client), history = await History.open(store, () => 'snapshot')
  t.after(async () => {await history.close(); await client.close(); await server.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  await history.commit(history.revision, [{type: 'note'}], [{text: 'kept'}])
  const bytes = new Uint8Array(1 << 20).map((_, index) => index % 251)
  const snapshot = {revision: history.revision, head: address(history.at(history.revision - 1)), bytes}
  await store.saveSnapshot(snapshot)
  const loaded = await store.loadSnapshot()
  assert.deepEqual({...loaded!, bytes: Buffer.from(loaded!.bytes)}, {...snapshot, bytes: Buffer.from(bytes)})
})
