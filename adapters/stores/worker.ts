import { parentPort, threadId } from 'node:worker_threads'
import {getHeapStatistics} from 'node:v8'
import {performance} from 'node:perf_hooks'
import { SqliteStore } from './sqlite.ts'
import {SqliteShard} from './sqlite-shard.ts'
import {existsSync} from 'node:fs'
import type {StoreBoundary, ContentLocation, StoreRecord} from '../../machine/history/store.ts'
import type {Json} from '../../machine/memory/value.ts'

export type Operation = Readonly<
  | { operation: 'read'; after: number }
  | { operation: 'get'; locations: readonly ContentLocation[] }
  | { operation: 'append'; sequence: number; record: string }
  | { operation: 'reset'; sequence: number; record: string; retained: readonly StoreRecord[] }
  | { operation: 'initialize'; records: readonly Readonly<{ sequence: number; record: string }>[] }
  | { operation: 'close' }
  | { operation: 'boundaries' }
  | { operation: 'checkpoint'; key: string; value?: Json }
>
export type Open = Readonly<{operation: 'open'; path: string; readOnly?: boolean; erasing?: boolean; checkpointOnly?: boolean;
  shared?: Readonly<{path: string; namespace: string}>}>
export type Request = Readonly<{id: number; store: number} & (Operation | Open | {operation: 'shutdown'} | {operation: 'statistics'})>
export type NativeStatistics = {threadId: number; processId: number; heap: ReturnType<typeof getHeapStatistics>; cpu: NodeJS.CpuUsage; loop: ReturnType<typeof performance.eventLoopUtilization>}
export type Reply = Readonly<{ id: number; store: number; records?: readonly Readonly<{sequence: number; record: string}>[]; values?: readonly (string | undefined)[]; error?: string; boundaries?: readonly StoreBoundary[]; statistics?: NativeStatistics; checkpoint?: Readonly<{head: string; machineId: string; value: Json}> }>

if (!parentPort && !process.send) throw new Error('Storage requires its owner channel')
let stopping = false
if (!parentPort) process.once('disconnect', () => {if (!stopping) process.exit(1)})
function reply(value: Reply, close = false) {
  if (parentPort) {parentPort.postMessage(value); if (close) parentPort.close()}
  else process.send!(value, error => {
    if (error) process.exit(1)
    if (close) {stopping = true; process.disconnect()}
  })
}
type OpenedStore = Pick<SqliteStore, 'get' | 'page' | 'append' | 'initialize' | 'reset' | 'boundaries' | 'close'>
  & Partial<Pick<ReturnType<SqliteShard['open']>, 'checkpoint' | 'invalidateCheckpoints'>>
const stores = new Map<number, {store: OpenedStore; erasing: boolean; checkpointOnly: boolean; shard?: SqliteShard}>()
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
        if (request.readOnly) throw new Error('Shared journal inspection requires its owning process; no read-only file snapshot was opened')
        if (existsSync(request.path)) throw new Error('Existing private history requires explicit migration before shared activation')
        shard = shards.get(request.shared.path)
        if (!shard) {shard = new SqliteShard(request.shared.path); shards.set(request.shared.path, shard)}
        store = shard.open(request.shared.namespace)
        try {if (!request.checkpointOnly) store.invalidateCheckpoints!()}
        catch (error) {store.close(); throw error}
      } else {
        if (request.checkpointOnly) throw new Error('Checkpoint inspection requires a shared journal')
        store = new SqliteStore(request.path, {readOnly: request.readOnly === true, erasing: request.erasing === true})
      }
      stores.set(request.store, {store, erasing: request.erasing === true, checkpointOnly: request.checkpointOnly === true, ...(shard ? {shard} : {})})
      return identity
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
    if (request.operation === 'initialize') store.initialize(request.records)
    else if (request.operation === 'close') {store.close(); stores.delete(request.store)}
    else if (request.operation === 'reset') store.reset(request.sequence, request.record, request.retained)
    else store.append(request.sequence, request.record)
    return identity
  } catch (error) {
    return {...identity, error: error instanceof Error ? error.message : 'Storage operation failed'}
  }
}

const receive = (message: Request | Readonly<{operation: 'batch'; requests: readonly Request[]}>) => {
  if (message.operation !== 'batch') {
    const result = execute(message)
    // Shutdown closes the port only after delivering its final acknowledgement.
    reply(result, message.operation === 'shutdown' && !result.error)
    return
  }
  const replies = new Map<number, Reply>(), groups = new Map<SqliteShard, Request[]>()
  for (const request of message.requests) {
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
  for (const request of message.requests) reply(replies.get(request.id)!)
}
if (parentPort) parentPort.on('message', receive)
else process.on('message', receive)
