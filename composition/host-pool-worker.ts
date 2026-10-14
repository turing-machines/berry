import {createHash} from 'node:crypto'
import {AssemblySource} from './assembly.ts'
import {getHeapStatistics} from 'node:v8'
import {performance} from 'node:perf_hooks'
import {ResidentHosts, type HostUse, type PooledStart, type HostResumePoint} from './resident-hosts.ts'
import {Logger, logError, type LogRecord} from '../utils/log.ts'
import type {HostAnnouncement} from './run-host.ts'
import {HostStorageClient, type StorageRequest, type StorageResult} from './host-storage.ts'

export type GroupStatistics = Awaited<ReturnType<ResidentHosts['statistics']>>
export type GroupStart = Omit<PooledStart, 'components' | 'bundle'> & Readonly<{
  bundle: Uint8Array
  components: Omit<PooledStart['components'], 'keyProtection'>
  protection?: string
}>
export type GroupRequest = Readonly<
  | StorageResult
  | {kind: 'configure'; configuration: GroupConfiguration}
  | {kind: 'open'; handle: number; id: string; restore: boolean; start: Omit<GroupStart, 'bundle'> & {artifact: string; bundle?: Uint8Array}}
  | {kind: 'stop'; handle: number}
  | {kind: 'release-source'; artifact: string}
  | {kind: 'reclaim'; handle: number; request: number}
  | {kind: 'statistics' | 'shutdown'; request: number}
  | {kind: 'protection-result'; request: number; bytes?: Uint8Array; error?: string}
>
export type GroupMessage = Readonly<
  | StorageRequest
  | {kind: 'announcement'; handle: number; value: HostAnnouncement}
  | {kind: 'restored'; handle: number; point: HostResumePoint}
  | {kind: 'closed' | 'released'; handle: number; error?: string}
  | {kind: 'reply'; request: number; statistics?: {pid: number; heap: ReturnType<typeof getHeapStatistics>;
    cpu: NodeJS.CpuUsage; loop: ReturnType<typeof performance.eventLoopUtilization>; resident: GroupStatistics;
    sources: Readonly<{count: number; bytes: number}>};
    reclaimed?: Readonly<{wakeAt?: number}>; error?: string}
  | {kind: 'protection'; handle: number; request: number; operation: 'seal' | 'open'; bytes: Uint8Array}
  | {kind: 'log'; record: LogRecord}
>
export type GroupReply = Extract<GroupMessage, {kind: 'reply'}>
export type GroupConfiguration = Readonly<{root: string; codeWorkers: number; codeQueue: number; logging: string}>

if (!process.send) throw new Error('Machine groups require their owning process channel')
const port = {postMessage(message: GroupMessage, delivered?: () => void) {
  if (process.connected) process.send!(message, error => {if (!error) delivered?.()})
}}
let storage: HostStorageClient | undefined
let hosts: ResidentHosts | undefined
let log = Logger.silent(), closing = false
const uses = new Map<number, {id: string; use: HostUse}>(), protection = new Map<number, ReturnType<typeof Promise.withResolvers<Uint8Array>>>()
const opening = new Map<number, {controller: AbortController; task: Promise<void>}>()
const artifacts = new Map<string, {source: AssemblySource; uses: number; released: boolean}>()
let sequence = 0
const failure = (error: unknown) => error instanceof Error ? error.message : 'Machine group operation failed'
const protect = (handle: number, operation: 'seal' | 'open', bytes: Uint8Array): Promise<Uint8Array> => {
  const request = ++sequence, result = Promise.withResolvers<Uint8Array>()
  protection.set(request, result)
  port.postMessage({kind: 'protection', handle, request, operation, bytes: new Uint8Array(bytes)} satisfies GroupMessage)
  return result.promise
}
const shutdown = async () => {
  closing = true
  for (const pending of opening.values()) pending.controller.abort()
  await Promise.all([...opening.values()].map(pending => pending.task))
  const stopping = hosts?.close()
  void stopping?.catch(() => {})
  await Promise.allSettled([...uses.values()].map(({use}) => use.closed))
  await stopping
  await storage?.close()
}
process.once('disconnect', () => {
  storage?.disconnect()
  for (const pending of protection.values()) pending.reject(new Error('Key protection owner disconnected'))
  protection.clear()
  void shutdown().catch(() => {process.exitCode = 1})
})
process.on('message', (message: GroupRequest) => {
  if (message.kind === 'storage-result') {storage?.receive(message); return}
  if (message.kind === 'configure') {
    if (hosts) throw new Error('Machine group is already configured')
    const configuration = message.configuration
    storage = new HostStorageClient(message => {
      if (!process.connected) throw new Error('Journal owner disconnected')
      process.send!(message, error => {if (error) storage?.disconnect(error)})
    }, Math.max(256, configuration.codeQueue))
    log = new Logger({sink: {write: record => port.postMessage({kind: 'log', record})},
      level: configuration.logging, timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
    hosts = new ResidentHosts(configuration.root, configuration.codeWorkers, configuration.codeQueue, log, 1, storage)
    return
  }
  if (message.kind === 'protection-result') {
    const held = protection.get(message.request)
    if (!held) return
    protection.delete(message.request)
    if (message.error || !message.bytes) held.reject(new Error(message.error ?? 'Missing key protection result'))
    else held.resolve(message.bytes)
    return
  }
  if (message.kind === 'release-source') {
    const held = artifacts.get(message.artifact)
    if (held) {
      held.released = true
      if (!held.uses) artifacts.delete(message.artifact)
    }
    return
  }
  if (message.kind === 'open') {
    const {handle, id, start} = message
    const controller = new AbortController()
    const task = Promise.resolve().then(async () => {
    let held: {source: AssemblySource; uses: number; released: boolean} | undefined
    let acquired = false, handedOff = false
    try {
      if (!hosts || closing) throw new Error('Machine group is not available')
      if (uses.has(handle)) throw new Error('Machine group handle is already owned')
      const {protection: protector, bundle, artifact, ...configuration} = start
      held = artifacts.get(artifact)
      if (bundle) {
        if (createHash('sha256').update(bundle).digest('hex') !== artifact) throw new Error('Invalid machine source transfer')
        if (!held) artifacts.set(artifact, held = {source: new AssemblySource(bundle), uses: 0, released: false})
        held.released = false
      }
      if (!held) throw new Error('Machine source is unavailable')
      held.uses++; acquired = true
      const selected: PooledStart = {...configuration, bundle: held.source, components: {...start.components,
        ...(protector ? {keyProtection: {id: protector, seal: bytes => protect(handle, 'seal', bytes), open: bytes => protect(handle, 'open', bytes)}} : {})}}
      if (message.restore) {
        const point = await hosts.resumePoint(selected).catch(error => {
          log.emit('warn', 'host.resume-checkpoint-unavailable', logError(error))
          return undefined
        })
        controller.signal.throwIfAborted()
        if (point) {port.postMessage({kind: 'restored', handle, point}); return}
      }
      controller.signal.throwIfAborted()
      const use = hosts.open(id, selected)
      uses.set(handle, {id, use})
      handedOff = true
      void use.readable.then(value => port.postMessage({kind: 'announcement', handle, value} satisfies GroupMessage), () => {})
      void use.ready.then(value => port.postMessage({kind: 'announcement', handle, value} satisfies GroupMessage), () => {})
      void use.closed.then(() => port.postMessage({kind: 'closed', handle} satisfies GroupMessage), error =>
        port.postMessage({kind: 'closed', handle, error: failure(error)} satisfies GroupMessage))
      void use.released.then(() => {port.postMessage({kind: 'released', handle} satisfies GroupMessage)}, error =>
        port.postMessage({kind: 'released', handle, error: failure(error)} satisfies GroupMessage))
      const original = held
      void Promise.allSettled([use.closed, use.released]).then(() => {
        uses.delete(handle)
        if (--original.uses === 0 && original.released) artifacts.delete(artifact)
      })
    } catch (error) {
      port.postMessage({kind: 'closed', handle, error: failure(error)} satisfies GroupMessage)
      port.postMessage({kind: 'released', handle} satisfies GroupMessage)
    } finally {
      if (!handedOff && acquired && held && --held.uses === 0 && held.released) artifacts.delete(start.artifact)
    }
    })
    opening.set(handle, {controller, task})
    void task.finally(() => opening.delete(handle))
    return
  }
  if (message.kind === 'stop') {
    opening.get(message.handle)?.controller.abort()
    void uses.get(message.handle)?.use.close().catch(() => {})
    return
  }
  const operation = async (): Promise<Omit<GroupReply, 'kind' | 'request'>> => {
    if (!hosts) throw new Error('Machine group is not configured')
    if (message.kind === 'statistics') return {statistics: {pid: process.pid, heap: getHeapStatistics(),
      cpu: process.cpuUsage(), loop: performance.eventLoopUtilization(), resident: await hosts.statistics(),
      sources: {count: artifacts.size, bytes: [...artifacts.values()].reduce((sum, held) => sum + held.source.byteLength, 0)}}}
    if (message.kind === 'reclaim') {
      const entry = uses.get(message.handle), reclaimed = entry && await hosts.reclaim(entry.id)
      return reclaimed === undefined ? {} : {reclaimed}
    }
    await shutdown()
    return {}
  }
  void operation().then(value => port.postMessage({kind: 'reply', request: message.request,
    ...value} satisfies GroupMessage, message.kind === 'shutdown' ? () => process.disconnect() : undefined), error =>
    port.postMessage({kind: 'reply', request: message.request, error: failure(error)} satisfies GroupMessage,
      message.kind === 'shutdown' ? () => process.disconnect() : undefined))
})
