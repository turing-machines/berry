import {parentPort, workerData} from 'node:worker_threads'
import {ResidentHosts, type HostUse, type PooledStart} from './resident-hosts.ts'
import {Logger, type LogRecord} from '../utils/log.ts'
import type {HostAnnouncement} from './run-host.ts'

export type GroupStatistics = Awaited<ReturnType<ResidentHosts['statistics']>>
export type GroupStart = Omit<PooledStart, 'components'> & Readonly<{
  components: Omit<PooledStart['components'], 'keyProtection'>
  protection?: string
}>
export type GroupRequest = Readonly<
  | {kind: 'open'; handle: number; id: string; start: GroupStart}
  | {kind: 'stop'; handle: number}
  | {kind: 'reclaim'; handle: number; request: number}
  | {kind: 'statistics' | 'shutdown'; request: number}
  | {kind: 'protection-result'; request: number; bytes?: Uint8Array; error?: string}
>
export type GroupMessage = Readonly<
  | {kind: 'announcement'; handle: number; value: HostAnnouncement}
  | {kind: 'closed' | 'released'; handle: number; error?: string}
  | {kind: 'reply'; request: number; statistics?: GroupStatistics; reclaimed?: Readonly<{wakeAt?: number}>; error?: string}
  | {kind: 'protection'; handle: number; request: number; operation: 'seal' | 'open'; bytes: Uint8Array}
  | {kind: 'log'; record: LogRecord}
>
export type GroupReply = Extract<GroupMessage, {kind: 'reply'}>
export type GroupConfiguration = Readonly<{root: string; codeWorkers: number; codeQueue: number; storageWorkers: number; logging: string}>

if (!parentPort) throw new Error('Machine groups require their owning worker port')
const port = parentPort, configuration = workerData as GroupConfiguration
const log = new Logger({sink: {write: record => port.postMessage({kind: 'log', record} satisfies GroupMessage)},
  level: configuration.logging, timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
const hosts = new ResidentHosts(configuration.root, configuration.codeWorkers, configuration.codeQueue, log, configuration.storageWorkers)
const uses = new Map<number, {id: string; use: HostUse}>(), protection = new Map<number, ReturnType<typeof Promise.withResolvers<Uint8Array>>>()
let sequence = 0
const failure = (error: unknown) => error instanceof Error ? error.message : 'Machine group operation failed'
const protect = (handle: number, operation: 'seal' | 'open', bytes: Uint8Array): Promise<Uint8Array> => {
  const request = ++sequence, result = Promise.withResolvers<Uint8Array>()
  protection.set(request, result)
  port.postMessage({kind: 'protection', handle, request, operation, bytes: new Uint8Array(bytes)} satisfies GroupMessage)
  return result.promise
}
port.on('message', (message: GroupRequest) => {
  if (message.kind === 'protection-result') {
    const held = protection.get(message.request)
    if (!held) return
    protection.delete(message.request)
    if (message.error || !message.bytes) held.reject(new Error(message.error ?? 'Missing key protection result'))
    else held.resolve(message.bytes)
    return
  }
  if (message.kind === 'open') {
    const {handle, id, start} = message
    try {
      if (uses.has(handle)) throw new Error('Machine group handle is already owned')
      const {protection: protector, ...configuration} = start
      const use = hosts.open(id, {...configuration, components: {...start.components,
        ...(protector ? {keyProtection: {id: protector, seal: bytes => protect(handle, 'seal', bytes), open: bytes => protect(handle, 'open', bytes)}} : {})}})
      uses.set(handle, {id, use})
      void use.readable.then(value => port.postMessage({kind: 'announcement', handle, value} satisfies GroupMessage), () => {})
      void use.ready.then(value => port.postMessage({kind: 'announcement', handle, value} satisfies GroupMessage), () => {})
      void use.closed.then(() => port.postMessage({kind: 'closed', handle} satisfies GroupMessage), error =>
        port.postMessage({kind: 'closed', handle, error: failure(error)} satisfies GroupMessage))
      void use.released.then(() => {port.postMessage({kind: 'released', handle} satisfies GroupMessage)}, error =>
        port.postMessage({kind: 'released', handle, error: failure(error)} satisfies GroupMessage))
      void Promise.allSettled([use.closed, use.released]).then(() => uses.delete(handle))
    } catch (error) {
      port.postMessage({kind: 'closed', handle, error: failure(error)} satisfies GroupMessage)
      port.postMessage({kind: 'released', handle} satisfies GroupMessage)
    }
    return
  }
  if (message.kind === 'stop') {void uses.get(message.handle)?.use.close().catch(() => {}); return}
  const shutdown = async () => {
    const stopping = hosts.close()
    void stopping.catch(() => {})
    await Promise.allSettled([...uses.values()].map(({use}) => use.closed))
    await stopping
  }
  const operation = async (): Promise<Omit<GroupReply, 'kind' | 'request'>> => {
    if (message.kind === 'statistics') return {statistics: await hosts.statistics()}
    if (message.kind === 'reclaim') {
      const entry = uses.get(message.handle), reclaimed = entry && await hosts.reclaim(entry.id)
      return reclaimed === undefined ? {} : {reclaimed}
    }
    await shutdown()
    return {}
  }
  void operation().then(value => port.postMessage({kind: 'reply', request: message.request,
    ...value} satisfies GroupMessage), error =>
    port.postMessage({kind: 'reply', request: message.request, error: failure(error)} satisfies GroupMessage))
    .finally(() => {if (message.kind === 'shutdown') port.close()})
})
