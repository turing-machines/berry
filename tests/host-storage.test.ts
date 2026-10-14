import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {FileStorePool, type StoreConnection} from '../adapters/stores/pool.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {History} from '../machine/history/history.ts'
import {address} from '../machine/memory/value.ts'
import {HostStorage, HostStorageClient, type StorageRequest} from '../composition/host-storage.ts'

test('compute groups share a physical journal owner while retaining exact namespace authority', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-journals-')), pool = new FileStorePool(1, root)
  const a = join(root, 'a.sqlite'), b = join(root, 'b.sqlite')
  const servers: HostStorage[] = [], clients: HostStorageClient[] = [], histories: History[] = []
  const group = (path: string) => {
    const server = new HostStorage(pool, candidate => candidate === path)
    const client = new HostStorageClient(message => {void server.receive(message).then(reply => client.receive(reply))})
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

test('group loss joins an accepted write before releasing its namespace and never repeats the write', async () => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let writes = 0, releases = 0
  const connection: StoreConnection = {
    async request(operation) {
      assert.equal(operation.operation, 'append'); writes++; entered.resolve(); await finish.promise
      return {id: 1, store: 1}
    },
    async close() {releases++},
  }
  const server = new HostStorage({open: () => connection}, path => path === '/original')
  await server.receive({kind: 'storage', request: 1, store: 1, operation: 'open', path: '/original', options: {}})
  const write = server.receive({kind: 'storage', request: 2, store: 1, operation: 'request', value: {operation: 'append', sequence: 0, record: 'accepted'}})
  await entered.promise
  const closed = server.close()
  assert.equal(releases, 0)
  const late = await server.receive({kind: 'storage', request: 3, store: 2, operation: 'open', path: '/original', options: {}})
  assert.match(late.error!, /closing/)
  finish.resolve(); await write; await closed
  assert.equal(releases, 1); assert.equal(writes, 1)
})

test('storage close retains commands admitted before open acknowledgement and rejects later commands', async () => {
  const opening = Promise.withResolvers<void>(), requests: StorageRequest[] = []
  const client = new HostStorageClient(message => {
    requests.push(message)
    const respond = () => client.receive({kind: 'storage-result', request: message.request,
      ...(message.operation === 'request' ? {reply: {id: 1, store: 1, records: []}} : {})})
    if (message.operation === 'open') void opening.promise.then(respond)
    else queueMicrotask(respond)
  })
  const store = client.open('/original'), reading = store.request({operation: 'read', after: -1}), closing = store.close()
  await assert.rejects(store.request({operation: 'read', after: -1}), /closing/)
  assert.deepEqual(requests.map(request => request.operation), ['open'])
  opening.resolve(); await reading; await closing; await client.close()
  assert.deepEqual(requests.map(request => request.operation), ['open', 'request', 'close'])
})

test('loss of the storage owner cannot fabricate a successful release acknowledgement', async () => {
  let original: StorageRequest | undefined
  const client = new HostStorageClient(message => {original = message})
  const store = client.open('/original')
  client.receive({kind: 'storage-result', request: original!.request})
  const read = store.request({operation: 'read', after: -1})
  client.disconnect()
  await assert.rejects(read, /disconnected/)
  await assert.rejects(store.close(), /disconnected/)
})
