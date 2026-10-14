import {Worker} from 'node:worker_threads'
import {createHash} from 'node:crypto'
import {Agent, request as httpRequest, type IncomingMessage, type ServerResponse} from 'node:http'
import {Listener} from '../server/listener.ts'
import {journalLayout} from '../adapters/stores/layout.ts'
import {immutable} from '../machine/memory/value.ts'
import type {SecretKeyProtection} from '../machine/secrets.ts'
import {Logger, logError} from '../utils/log.ts'
import type {HostAnnouncement} from './run-host.ts'
import type {HostUse, PooledStart} from './resident-hosts.ts'
import type {GroupConfiguration, GroupMessage, GroupRequest, GroupStart, GroupStatistics} from './host-pool-worker.ts'
export type {HostUse} from './resident-hosts.ts'

type GroupUse = Readonly<{
  announce(value: HostAnnouncement): void
  closed(error?: Error): void
  released(error?: Error): void
  protection?: SecretKeyProtection
}>

// One V8 event loop is a scheduling and GC domain. Its machine uses have their
// own lifecycle; disappearance of a worker never fabricates clean releases.
class Group {
  readonly #worker: Worker
  readonly #uses = new Map<number, {use: GroupUse; closed: boolean; released: boolean}>()
  readonly #requests = new Map<number, ReturnType<typeof Promise.withResolvers<GroupStatistics | undefined>>>()
  readonly #exited = Promise.withResolvers<void>()
  #sequence = 0
  #failure: Error | undefined
  #closing: Promise<void> | undefined

  constructor(configuration: GroupConfiguration, log: Logger) {
    this.#worker = new Worker(new URL('./host-pool-worker.ts', import.meta.url), {
      workerData: configuration,
      execArgv: process.execArgv.flatMap((arg, index, args) =>
        arg === '--import' || arg === '--require' ? [arg, args[index + 1]!]
        : arg.startsWith('--import=') || arg.startsWith('--require=') ? [arg] : []),
    })
    this.#worker.on('message', (message: GroupMessage) => {
      if (message.kind === 'log') {
        const record = message.record
        log.scope(record.scope).emit(record.severityText, record.name, record.attributes)
        return
      }
      if (message.kind === 'reply') {
        const request = this.#requests.get(message.request)
        if (!request) {this.#fail(new Error('Unexpected machine group acknowledgement')); return}
        this.#requests.delete(message.request)
        if (message.error) request.reject(new Error(message.error))
        else request.resolve(message.statistics)
        return
      }
      const held = this.#uses.get(message.handle)
      if (!held) {this.#fail(new Error('Unexpected machine group handle')); return}
      const {use} = held
      if (message.kind === 'announcement') use.announce(message.value)
      else if (message.kind === 'closed') {
        held.closed = true
        use.closed(message.error ? new Error(message.error) : undefined)
        if (held.released) this.#uses.delete(message.handle)
      }
      else if (message.kind === 'released') {
        held.released = true
        use.released(message.error ? new Error(message.error) : undefined)
        if (held.closed) this.#uses.delete(message.handle)
      } else if (message.kind === 'protection') {
        void (async () => {
          try {
            if (!use.protection || !['seal', 'open'].includes(message.operation) || !(message.bytes instanceof Uint8Array))
              throw new Error('Key protection is unavailable')
            const bytes = await use.protection[message.operation](new Uint8Array(message.bytes))
            this.#send({kind: 'protection-result', request: message.request, bytes: new Uint8Array(bytes)})
          } catch {
            this.#send({kind: 'protection-result', request: message.request, error: 'Key protection operation failed'})
          }
        })().catch(error => this.#fail(error instanceof Error ? error : new Error('Key protection transport failed')))
      }
    })
    this.#worker.on('error', error => this.#fail(error))
    this.#worker.on('exit', code => {
      this.#fail(new Error('Machine group exited before its original release (' + code + ')'))
      this.#exited.resolve()
    })
  }

  #fail(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    for (const request of this.#requests.values()) request.reject(error)
    this.#requests.clear()
    for (const {use, closed, released} of this.#uses.values()) {
      if (!closed) use.closed(error)
      if (!released) use.released(error)
    }
    this.#uses.clear()
  }

  #send(message: GroupRequest): void {
    if (this.#failure) throw this.#failure
    this.#worker.postMessage(message)
  }

  open(handle: number, id: string, start: GroupStart, use: GroupUse): void {
    if (this.#closing) throw new Error('Machine group is closing')
    this.#uses.set(handle, {use, closed: false, released: false})
    try {this.#send({kind: 'open', handle, id, start})}
    catch (error) {this.#uses.delete(handle); throw error}
  }
  stop(handle: number): void {this.#send({kind: 'stop', handle})}
  #request(kind: 'statistics' | 'shutdown'): Promise<GroupStatistics | undefined> {
    const request = ++this.#sequence, result = Promise.withResolvers<GroupStatistics | undefined>()
    this.#requests.set(request, result)
    try {this.#send({kind, request})}
    catch (error) {this.#requests.delete(request); result.reject(error)}
    return result.promise
  }
  async statistics() {
    if (this.#failure || this.#closing || this.#worker.threadId < 0) return undefined
    try {
      const [resident, heap, cpu] = await Promise.all([this.#request('statistics'), this.#worker.getHeapStatistics(), this.#worker.cpuUsage()])
      return {threadId: this.#worker.threadId, heap, cpu, loop: this.#worker.performance.eventLoopUtilization(), resident}
    } catch (error) {
      if (this.#failure || this.#closing || (error as NodeJS.ErrnoException).code === 'ERR_WORKER_NOT_RUNNING') return undefined
      throw error
    }
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      let failure: unknown
      try {await this.#request('shutdown')} catch (error) {failure = error}
      await this.#exited.promise
      if (failure) throw failure
    })()
  }
}

type Record = {use: HostUse; group: Group | undefined; endpoint: HostAnnouncement | undefined; cancelled: boolean}
type Artifact = {bytes: Uint8Array<SharedArrayBuffer>; uses: number}

// The public listener and activation receipts stay responsive independently of
// machine execution. Persistent shard placement survives changing worker counts.
export class HostPool {
  readonly #root: string
  readonly #code: number
  readonly #storage: number
  readonly #queue: number
  readonly #idleMs: number
  readonly #log: Logger
  readonly #layout: ReturnType<typeof journalLayout>
  readonly #groups: (Group | undefined)[]
  readonly #records = new Map<string, Record>()
  readonly #artifacts = new Map<string, Artifact>()
  readonly #agent = new Agent({keepAlive: true, maxFreeSockets: 16})
  #sequence = 0
  #listener: Listener | undefined
  #listening: Promise<string> | undefined
  #bind: PooledStart['bind']
  #failure: unknown
  #closing: Promise<void> | undefined

  constructor(root: string, codeWorkers: number, codeQueue: number, log = Logger.silent(), storageWorkers = 1, idleMs = 0) {
    if (![codeWorkers, storageWorkers, codeQueue].every(value => Number.isSafeInteger(value) && value > 0))
      throw new Error('Machine pool requires positive worker and queue counts')
    if (!Number.isSafeInteger(idleMs) || idleMs < 0) throw new Error('Idle residence must be a nonnegative millisecond duration')
    this.#idleMs = idleMs
    this.#root = root; this.#code = codeWorkers; this.#storage = storageWorkers; this.#queue = codeQueue; this.#log = log
    this.#layout = journalLayout(root, storageWorkers)
    this.#groups = Array(Math.min(codeWorkers, storageWorkers, this.#layout.shards)).fill(undefined)
  }
  get(id: string): HostUse | undefined {return this.#records.get(id)?.use}

  async statistics() {
    const groups = await Promise.all(this.#groups.map(group => group?.statistics()))
    return {machines: this.#records.size,
      resident: groups.reduce((sum, group) => sum + (group?.resident?.resident ?? 0), 0),
      sleeping: groups.reduce((sum, group) => sum + (group?.resident?.sleeping ?? 0), 0), groups,
      code: {uses: groups.reduce((sum, group) => sum + (group?.resident?.code.uses ?? 0), 0),
        queued: groups.reduce((sum, group) => sum + (group?.resident?.code.queued ?? 0), 0),
        workers: groups.flatMap(group => group?.resident?.code.workers ?? [])},
      storage: groups.flatMap(group => group?.resident?.storage ?? [])}
  }

  open(id: string, start: PooledStart): HostUse {
    if (this.#closing) throw new Error('Host pool is closing')
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Host activation requires a bounded identity')
    if (this.#records.has(id)) throw new Error('Host activation is already owned; inspect its original use')
    const handle = ++this.#sequence, execution = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const readable = Promise.withResolvers<HostAnnouncement>(), ready = Promise.withResolvers<HostAnnouncement>()
    void readable.promise.catch(() => {}); void ready.promise.catch(() => {})
    const closed = execution.promise.then(() => {
      readable.reject(new Error('Host activation closed before becoming readable'))
      ready.reject(new Error('Host activation closed before initialization completed'))
    }, error => {readable.reject(error); ready.reject(error); throw error})
    const released = release.promise.then(() => {if (this.#records.get(id) === record) this.#records.delete(id)})
    void closed.catch(() => {}); void released.catch(() => {})
    const use: HostUse = Object.freeze({readable: readable.promise, ready: ready.promise, closed, released, close: () => {
      if (!record.cancelled) {
        record.cancelled = true
        try {record.group?.stop(handle)} catch (error) {execution.reject(error); release.reject(error)}
      }
      return released
    }})
    const record: Record = {use, group: undefined, endpoint: undefined, cancelled: false}
    this.#records.set(id, record)
    let artifact: Artifact | undefined, key: string | undefined
    try {
      const {bundle: input, components: {keyProtection, ...components}, ...options} = start
      const settings = immutable({...options, components})
      // Capture bytes before yielding. Only this owner constructs and retains
      // the shared read-only input; each machine still takes its private copy.
      const bytes = new Uint8Array(input)
      key = createHash('sha256').update(bytes).digest('hex')
      artifact = this.#artifacts.get(key)
      if (!artifact) {
        const shared = new Uint8Array(new SharedArrayBuffer(bytes.byteLength)); shared.set(bytes)
        artifact = {bytes: shared, uses: 0}; this.#artifacts.set(key, artifact)
      }
      artifact.uses++
      const held = artifact, hash = key
      void released.finally(() => {if (--held.uses === 0) this.#artifacts.delete(hash)}).catch(() => {})
      const index = this.#layout(components.state).shard % this.#groups.length
      void this.#listen(start.bind).then(origin => {
        if (record.cancelled || this.#closing) {execution.resolve(); release.resolve(); return}
        const portion = (total: number) => Math.floor(total / this.#groups.length) + Number(index < total % this.#groups.length)
        const group = this.#groups[index] ??= new Group({root: this.#root, codeWorkers: portion(this.#code),
          storageWorkers: portion(this.#storage), codeQueue: this.#queue, logging: this.#log.configuration, idleMs: this.#idleMs}, this.#log)
        const wire: GroupStart = {...settings, bundle: held.bytes, bind: 'loopback', clientOrigin: settings.clientOrigin ?? origin,
          ...(keyProtection ? {protection: keyProtection.id} : {})}
        group.open(handle, id, wire, {
          announce: value => {
            record.endpoint = value
            const publicValue = {...value, url: origin + '/activations/' + id}
            readable.resolve(publicValue)
            if (value.phase === 'running') ready.resolve(publicValue)
          },
          closed: error => {record.endpoint = undefined; error ? execution.reject(error) : execution.resolve()},
          released: error => {error ? release.reject(error) : release.resolve()},
          ...(keyProtection ? {protection: {id: keyProtection.id, seal: keyProtection.seal.bind(keyProtection), open: keyProtection.open.bind(keyProtection)}} : {}),
        })
        record.group = group
      }).catch(error => {execution.reject(error); release.resolve()})
    } catch (error) {execution.reject(error); release.resolve()}
    return use
  }

  #listen(bind: PooledStart['bind'] = 'loopback'): Promise<string> {
    if (this.#listener && this.#bind !== bind) return Promise.reject(new Error('Shared listener bind differs'))
    if (!this.#listener) {
      this.#bind = bind
      this.#listener = new Listener(async (request, response, port) => {
        if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(request.headers.host ?? '')) {
          response.writeHead(403, {'content-type': 'application/json', 'cache-control': 'no-store'}).end('{"error":"Host or Origin is not allowed"}')
          return
        }
        const match = /^\/activations\/([a-zA-Z0-9_-]{1,128})(\/[^#]*)$/.exec(request.url ?? '')
        const record = match && this.#records.get(match[1]!)
        if (!record?.endpoint || record.cancelled || this.#closing) {
          response.writeHead(this.#closing ? 503 : 404, {'content-type': 'application/json', 'cache-control': 'no-store'})
            .end('{"error":"Machine activation is unavailable"}')
          return
        }
        await this.#forward(request, response, record.endpoint.url)
      }, bind, 0)
      this.#listening = this.#listener.listen()
      void this.#listener.closed.catch(error => {this.#failure = error; void this.close().catch(() => {})})
      void this.#listening.catch(error => {this.#failure = error; this.#log.emit('error', 'host.listener-failed', logError(error))})
    }
    return this.#listening!
  }

  #forward(request: IncomingMessage, response: ServerResponse, endpoint: string): Promise<void> {
    return new Promise(resolve => {
      const target = new URL(request.url ?? '/', endpoint)
      const upstream = httpRequest(target, {method: request.method, headers: {...request.headers, host: target.host, connection: 'keep-alive'}, agent: this.#agent})
      let ended = false, complete = false
      const finish = () => {if (!ended) {ended = true; if (!complete) upstream.destroy(); resolve()}}
      const failure = () => {
        if (ended || response.destroyed || response.writableEnded) {finish(); return}
        if (!response.headersSent) response.writeHead(502, {'content-type': 'application/json', 'cache-control': 'no-store'}).end('{"error":"Machine transport is unavailable"}')
        else response.destroy()
        finish()
      }
      upstream.on('error', failure)
      request.once('aborted', finish)
      response.once('close', finish)
      response.once('finish', finish)
      upstream.once('response', incoming => {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers)
        incoming.once('end', () => {complete = true})
        incoming.once('error', failure)
        incoming.pipe(response)
      })
      request.pipe(upstream)
    })
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const results = await Promise.allSettled([...this.#records.values()].map(record => record.use.close()))
      const groups = await Promise.allSettled(this.#groups.flatMap(group => group ? [group.close()] : []))
      this.#agent.destroy()
      if (this.#listener) try {await this.#listener.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const failures = [...results, ...groups].flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (this.#failure) failures.push(this.#failure)
      if (failures.length) throw new AggregateError(failures, 'Host pool cleanup is unconfirmed')
    })()
  }
}
