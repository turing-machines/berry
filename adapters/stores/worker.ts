import { parentPort, threadId } from 'node:worker_threads'
import {getHeapStatistics} from 'node:v8'
import {performance} from 'node:perf_hooks'
import {createServer} from 'node:http'
import {randomBytes, timingSafeEqual} from 'node:crypto'
import {readStoreJSON} from './transport.ts'
import type {Operation, Request, Reply} from './protocol.ts'
import { SqliteStore } from './sqlite.ts'
import {SqliteShard} from './sqlite-shard.ts'
import {existsSync} from 'node:fs'

if (!parentPort && !process.send) throw new Error('Storage requires its owner channel')
let stopping = false
if (!parentPort) process.once('disconnect', () => {if (!stopping) process.exit(1)})
function reply(value: Reply, close = false) {
  if (parentPort) {parentPort.postMessage(value); if (close) parentPort.close()}
  else process.send!(value, error => {
    if (error) process.exit(1)
    if (close) {stopping = true; server?.closeAllConnections(); server?.close(); process.disconnect()}
  })
}
type OpenedStore = Pick<SqliteStore, 'get' | 'page' | 'entries' | 'append' | 'initialize' | 'reset' | 'boundaries' | 'loadSnapshot' | 'saveSnapshot' | 'close'>
  & Partial<Pick<ReturnType<SqliteShard['open']>, 'checkpoint' | 'invalidateCheckpoints'>>
const stores = new Map<number, {store: OpenedStore; erasing: boolean; checkpointOnly: boolean; shard?: SqliteShard; token?: string; revoked?: boolean}>()
const shards = new Map<string, SqliteShard>()
function execute(request: Request): Reply {
  const identity = {id: request.id, store: request.store}
  try {
    if (request.operation === 'statistics') return {...identity, statistics: {threadId, processId: process.pid,
      heap: getHeapStatistics(), cpu: process.cpuUsage(), loop: performance.eventLoopUtilization()}}
    if (request.operation === 'shutdown') {
      if (stores.size) throw new Error('Storage shutdown requires all uses to be released')
      for (const shard of shards.values()) shard.close()
      shards.clear()
      return identity
    }
    if (request.operation === 'open') {
      if (stores.has(request.store)) throw new Error('Storage connection is already open')
      let store: OpenedStore
      let shard: SqliteShard | undefined
      if (request.shared) {
        if (request.readOnly && request.erasing) throw new Error('Read-only storage cannot erase history')
        if (existsSync(request.path)) throw new Error('Existing private history requires explicit migration before shared activation')
        shard = shards.get(request.shared.path)
        if (!shard) {
          if (request.readOnly && !existsSync(request.shared.path)) throw new Error('Shared inspection requires an existing journal')
          shard = new SqliteShard(request.shared.path); shards.set(request.shared.path, shard)
        }
        store = shard.open(request.shared.namespace, request.readOnly === true)
        try {if (!request.checkpointOnly && !request.readOnly) store.invalidateCheckpoints!()}
        catch (error) {store.close(); throw error}
      } else {
        if (request.checkpointOnly) throw new Error('Checkpoint inspection requires a shared journal')
        store = new SqliteStore(request.path, {readOnly: request.readOnly === true, erasing: request.erasing === true})
      }
      const token = server ? randomBytes(32).toString('base64url') : undefined
      stores.set(request.store, {store, erasing: request.erasing === true, checkpointOnly: request.checkpointOnly === true,
        ...(shard ? {shard} : {}), ...(token ? {token} : {})})
      return {...identity, ...(token ? {endpoint: {url: origin + '/stores/' + request.store, token}} : {})}
    }
    const held = stores.get(request.store)
    if (!held) throw new Error('Storage connection is unavailable')
    const {store} = held
    if (held.checkpointOnly && (request.operation !== 'close' && (request.operation !== 'checkpoint' || request.value !== undefined)))
      throw new Error('Checkpoint inspection cannot read history or mutate storage')
    if (held.erasing && !['boundaries', 'reset', 'close'].includes(request.operation))
      throw new Error('Erasure storage cannot restore or append history')
    if (request.operation === 'boundaries') {
      return {...identity, boundaries: store.boundaries()}
    }
    if (request.operation === 'checkpoint') {
      if (!store.checkpoint) throw new Error('Checkpoint requires a shared journal')
      const checkpoint = store.checkpoint(request.key, request.value)
      return {...identity, ...(checkpoint === undefined ? {} : {checkpoint})}
    }
    if (request.operation === 'get') {
      return {...identity, values: store.get(request.locations)}
    }
    if (request.operation === 'read') {
      return {...identity, records: store.page(request.after)}
    }
    if (request.operation === 'entries') {
      return {...identity, records: store.entries(request.after, request.limit)}
    }
    if (request.operation === 'load-snapshot') {
      const snapshot = store.loadSnapshot()
      return {...identity, ...(snapshot ? {snapshot: {revision: snapshot.revision, head: snapshot.head,
        bytes: Buffer.from(snapshot.bytes.buffer, snapshot.bytes.byteOffset, snapshot.bytes.byteLength).toString('base64')}} : {})}
    }
    if (request.operation === 'save-snapshot') {
      if (typeof request.bytes !== 'string') throw new Error('Invalid snapshot')
      store.saveSnapshot(request.revision, request.head, Buffer.from(request.bytes, 'base64'))
      return identity
    }
    if (request.operation === 'initialize') store.initialize(request.records)
    else if (request.operation === 'close') {store.close(); stores.delete(request.store)}
    else if (request.operation === 'reset') store.reset(request.sequence, request.record, request.retained)
    else if (request.operation === 'append') store.append(request.sequence, request.record)
    return identity
  } catch (error) {
    return {...identity, error: error instanceof Error ? error.message : 'Storage operation failed'}
  }
}

function executeBatch(requests: readonly Request[]): readonly Reply[] {
  const replies = new Map<number, Reply>(), groups = new Map<SqliteShard, Request[]>()
  for (const request of requests) {
    const shard = stores.get(request.store)?.shard
    if (!shard || request.operation !== 'append') replies.set(request.id, execute(request))
    else {
      const group = groups.get(shard)
      if (group) group.push(request)
      else groups.set(shard, [request])
    }
  }
  for (const [shard, group] of groups) {
    try {shard.batch(() => {for (const request of group) replies.set(request.id, execute(request))})}
    catch (error) {
      for (const request of group) if (!replies.get(request.id)?.error) replies.set(request.id,
        {id: request.id, store: request.store, error: error instanceof Error ? error.message : 'Shared commit failed'})
    }
  }
  // No successful write receipt escapes before its physical COMMIT returns.
  return requests.map(request => replies.get(request.id)!)
}

type Ticket = {request: Request; deliver(reply: Reply): void}
const queues = new Map<number, Ticket[]>()
let scheduled = false
function enqueue(ticket: Ticket) {
  if (ticket.request.operation === 'close') {
    const held = stores.get(ticket.request.store)
    if (held) held.revoked = true
  }
  const queue = queues.get(ticket.request.store)
  if (queue) queue.push(ticket)
  else queues.set(ticket.request.store, [ticket])
  if (!scheduled) {scheduled = true; setImmediate(drain)}
}
function drain() {
  scheduled = false
  const batch: Ticket[] = []
  while (queues.size && batch.length < 64) {
    const [id, queue] = queues.entries().next().value!
    if (batch.length && batch[0]!.request.operation !== queue[0]!.request.operation) break
    batch.push(queue.shift()!); queues.delete(id)
    if (queue.length) queues.set(id, queue)
  }
  const results = executeBatch(batch.map(ticket => ticket.request))
  for (const [i, ticket] of batch.entries()) ticket.deliver(results[i]!)
  if (queues.size) {scheduled = true; setImmediate(drain)}
}

let origin = '', active = 0, control = 0, sequence = 0
const capacity = !parentPort ? Number(process.argv[2]) : 0
if (!parentPort && (!Number.isSafeInteger(capacity) || capacity < 1)) throw new Error('Isolated storage requires its request capacity')
const server = !parentPort ? createServer((request, response) => {
  const match = /^\/stores\/(\d+)$/.exec(request.url ?? '')
  const id = match && Number(match[1]), held = id === null ? undefined : stores.get(id)
  const received = Buffer.from(String(request.headers.authorization ?? '')), expected = Buffer.from('Bearer ' + (held?.token ?? ''))
  if (request.method !== 'POST' || !held?.token || held.revoked || request.headers.host !== origin.slice(7)
    || received.length !== expected.length || !timingSafeEqual(received, expected)) {
    response.writeHead(404, {'connection': 'close'}).end(); return
  }
  if (active + control >= capacity) {response.writeHead(503, {'connection': 'close'}).end(); return}
  active++
  let ended = false, completed = false
  // Disconnecting cannot free admission while an accepted write is queued.
  const release = () => {if (completed && !ended) {ended = true; active--}}
  response.once('close', release); response.once('finish', release)
  void (async () => {
    if (request.headers['content-type'] !== 'application/json' || request.headers['content-encoding']) throw new Error('Invalid journal representation')
    const value = await readStoreJSON(request) as Operation
    if (!value || typeof value !== 'object' || !['read', 'entries', 'get', 'append', 'reset', 'initialize', 'boundaries', 'checkpoint', 'load-snapshot', 'save-snapshot'].includes(value.operation))
      throw new Error('Invalid journal operation')
    if (stores.get(id!) !== held || held.revoked) throw new Error('Journal connection was released')
    enqueue({request: {...value, store: id!, id: --sequence}, deliver: result => {
      completed = true
      if (!response.destroyed && !response.headersSent) response.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify(result))
      else release()
    }})
  })().catch(() => {
    completed = true
    if (!response.destroyed && !response.headersSent) response.writeHead(400, {'connection': 'close'}).end()
    else release()
  })
}) : undefined
const listening = server ? new Promise<void>((resolve, reject) => {
  server.once('error', reject)
  // The granted client owns an idle connection's lifetime and destroys it on
  // release. A server-side idle close races the client's next request on that
  // socket; the reset fails an append that cannot be safely repeated.
  server.requestTimeout = 30000; server.headersTimeout = 5000; server.keepAliveTimeout = 0
  server.listen(0, '127.0.0.1', () => {
    origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port
    resolve()
  })
}) : Promise.resolve()

function receive(message: Request | Readonly<{operation: 'batch'; requests: readonly Request[]}>) {
  const requests = message.operation === 'batch' ? message.requests : [message]
  control += requests.length
  // Keep each original IPC batch's response order while sharing the physical
  // commit queue with direct machine requests.
  const results = new Map<number, Reply>()
  for (const request of requests) enqueue({request, deliver: result => {
    control--
    results.set(request.id, result)
    if (results.size === requests.length) for (const original of requests) {
      const value = results.get(original.id)!
      reply(value, original.operation === 'shutdown' && !value.error)
    }
  }})
}
if (parentPort) parentPort.on('message', receive)
else process.on('message', message => {void listening.then(() => receive(message as Parameters<typeof receive>[0]))})
