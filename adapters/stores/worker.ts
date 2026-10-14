import { parentPort } from 'node:worker_threads'
import { SqliteStore } from './sqlite.ts'
import type {StoreBoundary, ContentLocation, StoreRecord} from '../../machine/history/store.ts'

export type Operation = Readonly<
  | { operation: 'read'; after: number }
  | { operation: 'get'; locations: readonly ContentLocation[] }
  | { operation: 'append'; sequence: number; record: string }
  | { operation: 'reset'; sequence: number; record: string; retained: readonly StoreRecord[] }
  | { operation: 'initialize'; records: readonly Readonly<{ sequence: number; record: string }>[] }
  | { operation: 'close' }
  | { operation: 'boundaries' }
>
export type Request = Readonly<{id: number; store: number} & (Operation | {operation: 'open'; path: string; readOnly?: boolean; erasing?: boolean})>
export type Reply = Readonly<{ id: number; store: number; records?: readonly Readonly<{sequence: number; record: string}>[]; values?: readonly (string | undefined)[]; error?: string; boundaries?: readonly StoreBoundary[] }>

if (!parentPort) throw new Error('Storage requires a worker port')
const port = parentPort
const stores = new Map<number, {store: SqliteStore; erasing: boolean}>()
port.on('message', (request: Request) => {
  const identity = {id: request.id, store: request.store}
  try {
    if (request.operation === 'open') {
      if (stores.has(request.store)) throw new Error('Storage connection is already open')
      const store = new SqliteStore(request.path, {readOnly: request.readOnly === true, erasing: request.erasing === true})
      stores.set(request.store, {store, erasing: request.erasing === true})
      port.postMessage(identity satisfies Reply)
      return
    }
    const held = stores.get(request.store)
    if (!held) throw new Error('Storage connection is unavailable')
    const {store} = held
    if (held.erasing && !['boundaries', 'reset', 'close'].includes(request.operation))
      throw new Error('Erasure storage cannot restore or append history')
    if (request.operation === 'boundaries') {
      port.postMessage({...identity, boundaries: store.boundaries()} satisfies Reply)
      return
    }
    if (request.operation === 'get') {
      port.postMessage({...identity, values: store.get(request.locations)} satisfies Reply)
      return
    }
    if (request.operation === 'read') {
      port.postMessage({...identity, records: store.page(request.after)} satisfies Reply)
      return
    }
    if (request.operation === 'initialize') store.initialize(request.records)
    else if (request.operation === 'close') {store.close(); stores.delete(request.store)}
    else if (request.operation === 'reset') store.reset(request.sequence, request.record, request.retained)
    else store.append(request.sequence, request.record)
    port.postMessage(identity satisfies Reply)
  } catch (error) {
    port.postMessage({...identity, error: error instanceof Error ? error.message : 'Storage operation failed'} satisfies Reply)
  }
})
