import { parentPort, workerData } from 'node:worker_threads'
import { SqliteStore } from './sqlite.ts'
import type {StoreBoundary} from '../../machine/history/store.ts'

export type Request = Readonly<{ id: number } & (
  | { operation: 'read'; after: number }
  | { operation: 'get'; sequence: number; ref: string }
  | { operation: 'append' | 'reset'; sequence: number; record: string }
  | { operation: 'initialize'; records: readonly Readonly<{ sequence: number; record: string }>[] }
  | { operation: 'close' }
  | { operation: 'boundaries' }
)>
export type Reply = Readonly<{ id: number; records?: readonly Readonly<{sequence: number; record: string}>[]; value?: string; error?: string; boundaries?: readonly StoreBoundary[] }>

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
      const value = store.get(request.sequence, request.ref)
      port.postMessage({ id: request.id, ...(value === undefined ? {} : { value }) } satisfies Reply)
      return
    }
    if (request.operation === 'read') {
      port.postMessage({ id: request.id, records: store.page(request.after) } satisfies Reply)
      return
    }
    if (request.operation === 'initialize') store.initialize(request.records)
    else if (request.operation === 'close') store.close()
    else store[request.operation](request.sequence, request.record)
    port.postMessage({ id: request.id } satisfies Reply)
    if (request.operation === 'close') port.close()
  } catch (error) {
    port.postMessage({ id: request.id, error: error instanceof Error ? error.message : 'Storage operation failed' } satisfies Reply)
  }
})
