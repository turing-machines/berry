import type {getHeapStatistics} from 'node:v8'
import type {performance} from 'node:perf_hooks'
import type {StoreBoundary, ContentLocation} from '../../machine/history/store.ts'
import type {Json} from '../../machine/memory/value.ts'

export type StoreEndpoint = Readonly<{url: string; token: string}>
export type Operation = Readonly<
  | {operation: 'read'; after: number}
  | {operation: 'entries'; after: number; limit?: number}
  | {operation: 'load-snapshot'}
  // Snapshot bytes travel as base64 in both the thread and HTTP transports.
  | {operation: 'save-snapshot'; revision: number; head: string; bytes: string}
  | {operation: 'get'; locations: readonly ContentLocation[]}
  | {operation: 'append'; sequence: number; record: string}
  | {operation: 'reset'; sequence: number; record: string; retained: readonly Readonly<{sequence: number; record: string}>[]}
  | {operation: 'initialize'; records: readonly Readonly<{sequence: number; record: string}>[]}
  | {operation: 'close'}
  | {operation: 'boundaries'}
  | {operation: 'checkpoint'; key: string; value?: Json}
>
export type Open = Readonly<{operation: 'open'; path: string; readOnly?: boolean; erasing?: boolean; checkpointOnly?: boolean;
  shared?: Readonly<{path: string; namespace: string}>}>
export type Request = Readonly<{id: number; store: number} & (Operation | Open | {operation: 'shutdown'} | {operation: 'statistics'})>
export type NativeStatistics = {threadId: number; processId: number; heap: ReturnType<typeof getHeapStatistics>; cpu: NodeJS.CpuUsage; loop: ReturnType<typeof performance.eventLoopUtilization>}
export type Reply = Readonly<{id: number; store: number; records?: readonly Readonly<{sequence: number; record: string}>[];
  values?: readonly (string | undefined)[]; error?: string; boundaries?: readonly StoreBoundary[]; statistics?: NativeStatistics;
  endpoint?: StoreEndpoint; checkpoint?: Readonly<{head: string; machineId: string; value: Json}>
  snapshot?: Readonly<{revision: number; head: string; bytes: string}>}>
