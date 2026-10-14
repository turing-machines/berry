import { parentPort, workerData } from 'node:worker_threads'
import { SqliteStore } from './sqlite.ts'
import type {StoreBoundary, ContentLocation, StoreRecord} from '../../machine/history/store.ts'

export type Request = Readonly<{ id: number } & (
  | { operation: 'read'; after: number }
  | { operation: 'get'; locations: readonly ContentLocation[] }
  | { operation: 'append'; sequence: number; record: string }
  | { operation: 'reset'; sequence: number; record: string; retained: readonly StoreRecord[] }
  | { operation: 'initialize'; records: readonly Readonly<{ sequence: number; record: string }>[] }
  | { operation: 'close' }
  | { operation: 'boundaries' }
)>
export type Reply = Readonly<{ id: number; records?: readonly Readonly<{sequence: number; record: string}>[]; values?: readonly (string | undefined)[]; error?: string; boundaries?: readonly StoreBoundary[] }>

if (!parentPort) throw new Error('Storage requires a worker port')
const port = parentPort
const store = new SqliteStore(workerData.path as string, {readOnly: workerData.readOnly === true, erasing: workerData.erasing === true})
port.postMessage({ id: 0 } satisfies Reply)
port.on('message', (request: Request) => {
  try {
    if (workerData.erasing && !['boundaries', 'reset', 'close'].includes(request.operation))
      throw new Error('Erasure storage cannot restore or append history')
    if (request.operation === 'boundaries') {
      port.postMessage({id: request.id, boundaries: store.boundaries()} satisfies Reply)
      return
    }
    if (request.operation === 'get') {
      port.postMessage({ id: request.id, values: store.get(request.locations) } satisfies Reply)
      return
    }
    if (request.operation === 'read') {
      port.postMessage({ id: request.id, records: store.page(request.after) } satisfies Reply)
      return
    }
    if (request.operation === 'initialize') store.initialize(request.records)
    else if (request.operation === 'close') store.close()
    else if (request.operation === 'reset') store.reset(request.sequence, request.record, request.retained)
    else store.append(request.sequence, request.record)
    port.postMessage({ id: request.id } satisfies Reply)
    if (request.operation === 'close') port.close()
  } catch (error) {
    port.postMessage({ id: request.id, error: error instanceof Error ? error.message : 'Storage operation failed' } satisfies Reply)
  }
})
