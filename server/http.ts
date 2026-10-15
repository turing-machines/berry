import type {IncomingMessage, ServerResponse} from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { Machine } from '../machine/machine.ts'
import type { Agents } from '../machine/agents.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import type { Message } from '../machine/ports/port.ts'
import type { HostChannel } from './channel.ts'
import {observationReady} from './channel.ts'
import { HTTPError, object, body, bodyBytes } from './request.ts'
import { bundleLimits, validateBundleLimits } from '../machine/memory/bundle.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import type { Clock } from '../machine/control/clock.ts'
import type {MachineInfo, ExecutionStatus, Instance, HistoryPage, Observation} from './protocol.ts'
import {serveFile, receiveFile} from './files.ts'
import {Logger, logError, logRoute} from '../utils/log.ts'
import {serviceRoute, serveService} from './service-proxy.ts'
import {Listener} from './listener.ts'
import {checkBearer, checkOrigin, authorizationCallback} from './admission.ts'
import {isObject} from '../utils/object.ts'
import {watch} from './watch.ts'

export type RequestContext = Readonly<{port: number; path: string; observed?: () => void}>

export type Configuration = Readonly<{
  token: string
  limits: Omit<Limits, 'deadline'> & Readonly<{timeout: number}>
  clientOrigin?: string
  bind?: 'loopback' | 'all-ipv4'
}>

function integer(value: string | null, fallback: number): number {
  if (value === null) return fallback
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new HTTPError(400, 'Invalid cursor or limit')
  return Number(value)
}

export class Server {
  readonly #log: Logger
  readonly closed: Promise<void>
  readonly #machine: Machine
  readonly #agents: Agents
  readonly #clock: Clock
  readonly #configuration: Configuration
  #listener: Listener | undefined
  readonly #responses = new Map<ServerResponse, boolean>()
  readonly #settle: (error?: unknown) => void
  readonly #resourceSource: () => readonly HostChannel[]
  #resources: ReadonlyMap<string, HostChannel> = new Map()
  readonly #reset: (() => void) | undefined
  readonly #stopWhenIdle: ((generation: number) => Promise<boolean>) | undefined
  readonly #initialization: Promise<void> | undefined
  #initializing = false
  #resetting = false
  #closing: Promise<void> | undefined
  #stopping = false
  #draining = false
  #fault: unknown

  constructor(machine: Machine, agents: Agents, configuration: Configuration, clock: Clock, resources: readonly HostChannel[] | (() => readonly HostChannel[]) = [], reset?: () => void, log = Logger.silent(), stopWhenIdle?: (generation: number) => Promise<boolean>, initialization?: Promise<void>) {
    this.#log = log.scope('http').with({machineId: machine.id})
    this.#reset = reset
    this.#stopWhenIdle = stopWhenIdle
    this.#initialization = initialization
    this.#initializing = initialization !== undefined
    void initialization?.then(() => {this.#initializing = false}, () => {this.#initializing = false})
    this.#resourceSource = typeof resources === 'function' ? resources : () => resources
    this.#readResources()
    if (!/^[\x21-\x7e]{32,256}$/.test(configuration.token)) throw new Error('Server requires a 32–256 character bearer token')
    if (configuration.bind !== undefined && !['loopback', 'all-ipv4'].includes(configuration.bind)) {
      throw new Error('Server bind must be loopback or all-ipv4')
    }
    if (configuration.clientOrigin !== undefined) {
      const origin = new URL(configuration.clientOrigin)
      if (origin.origin !== configuration.clientOrigin || !['http:', 'https:'].includes(origin.protocol)
        || origin.protocol === 'http:' && !['127.0.0.1', 'localhost'].includes(origin.hostname)) {
        throw new Error('Client origin must be HTTPS or loopback HTTP')
      }
    }
    this.#machine = machine
    this.#clock = clock
    validateLimits({...configuration.limits, deadline: configuration.limits.timeout}, 0)
    this.#agents = agents
    this.#configuration = immutable(configuration)
    let settle!: (error?: unknown) => void
    this.closed = new Promise<void>((resolve, reject) => { settle = error => error === undefined ? resolve() : reject(error) })
    this.#settle = settle
    void this.closed.catch(() => {})
  }

  async listen(port = 0): Promise<string> {
    if (this.#listener || this.#stopping) throw new Error('Invalid server listen')
    const listener = this.#listener = new Listener((request, response, port) => this.handle(request, response,
      {port, path: request.url ?? ''}), this.#configuration.bind)
    void listener.closed.catch(error => this.#fail(error))
    const url = await listener.listen(port)
    this.#log.emit('info', 'http.listening', {port: Number(new URL(url).port)})
    return url
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#stopping = true
    this.#closing = (async () => {
      for (const response of this.#responses.keys()) response.destroy()
      await this.#listener?.close()
      this.#settle(this.#fault)
    })()
    return this.#closing
  }

  /** Stop new admissions and finish already accepted mutation replies before
   * replacing this handler. Event subscriptions do not pin an activation. */
  async drain(): Promise<void> {
    this.#draining = true
    await Promise.all([...this.#responses].filter(([response, mutation]) => mutation && !response.writableFinished && !response.destroyed)
      .map(([response]) => new Promise<void>(resolve => {
        const done = () => {clearTimeout(timer); response.off('finish', done); response.off('close', done); resolve()}
        const timer = setTimeout(done, 15000)
        response.once('finish', done); response.once('close', done)
      })))
  }

  #fail(error: unknown): void {
    if (this.#stopping) return
    this.#log.emit('error', 'http.failed', logError(error))
    this.#fault = error
    void this.close()
  }

  #readResources(): void {
    const resources = this.#resourceSource()
    if (resources.some(resource => !/^[a-z][a-z0-9-]{0,63}$/.test(resource.name))
      || new Set(resources.map(resource => resource.name)).size !== resources.length) throw new Error('Invalid host resources')
    this.#resources = new Map(resources.map(resource => [resource.name, resource]))
  }

  #info(): MachineInfo {
    this.#readResources()
    const executionId = this.#agents.entry ? this.#agents.current(this.#agents.entry) : undefined
    return {machineId: this.#machine.id, generation: this.#machine.generation, resettable: !!this.#reset,
      ...(this.#initializing ? {initializing: true as const} : {}), revision: this.#machine.revision,
      resources: [...this.#resources.keys()], ...(this.#agents.entry ? {entry: this.#agents.entry} : {}),
      agents: this.#agents.list(), pending: this.#agents.pending(), ...(this.#agents.home ? {home: this.#agents.home} : {}),
      ...(executionId === undefined ? {} : {executionId})}
  }

  async *#observeInfo(signal: AbortSignal): AsyncGenerator<MachineInfo> {
    let changed = Promise.withResolvers<void>(), failure: Error | undefined, active = true
    const notify = (error?: Error) => {failure ??= error; changed.resolve()}
    const unwatch = this.#machine.watch(notify), abort = () => changed.resolve()
    signal.addEventListener('abort', abort, {once: true})
    void this.#initialization?.then(() => {if (active) notify()}, () => {if (active) notify(new Error('Machine initialization failed'))})
    try {
      for (;;) {
        signal.throwIfAborted()
        if (failure) throw failure
        const next = changed.promise
        yield this.#info()
        await next
        changed = Promise.withResolvers<void>()
      }
    } finally {active = false; unwatch(); signal.removeEventListener('abort', abort)}
  }

  async #prepare(signal: AbortSignal): Promise<void> {
    if (!this.#initialization) return
    signal.throwIfAborted()
    const cancelled = Promise.withResolvers<never>()
    const abort = () => cancelled.reject(signal.reason)
    signal.addEventListener('abort', abort, {once: true})
    try {await Promise.race([this.#initialization, cancelled.promise]); signal.throwIfAborted()}
    finally {signal.removeEventListener('abort', abort)}
  }

  async *#observeResource(name: string, signal: AbortSignal): AsyncIterable<unknown> {
    if (!this.#resources.has(name)) {await this.#prepare(signal); this.#readResources()}
    const channel = this.#resources.get(name)
    if (!channel) throw new HTTPError(404, 'Observation resource is unavailable')
    yield* channel.subscribe(signal)
  }

  // A trusted listener supplies its bound port and the selected machine-relative
  // path. Headers, body and authorization remain the original client request.
  async handle(request: IncomingMessage, response: ServerResponse, context: RequestContext): Promise<void> {
    this.#responses.set(response, request.method === 'POST')
    const started = this.#log.time(), requestId = randomUUID()
    let route = 'admission', reported = false
    let operation: string | undefined
    const report = () => {
      if (reported) return
      reported = true
      response.removeListener('finish', report); response.removeListener('close', report)
      const durationMs = this.#log.elapsed(started), complete = response.writableFinished
      this.#log.emit(!complete || response.statusCode >= 400 ? 'warn' : request.method === 'GET' && durationMs < 2000 ? 'debug' : 'info',
        'http.request', {requestId, route, ...(operation ? {operation} : {}), method: ['GET', 'POST', 'HEAD', 'OPTIONS'].includes(request.method ?? '') ? request.method : 'OTHER',
          statusCode: response.statusCode, durationMs, complete,
          outcome: !complete ? 'disconnected' : response.statusCode >= 500 ? 'failed' : response.statusCode >= 400 ? 'refused' : 'completed'})
    }
    response.once('finish', report); response.once('close', report)
    const lifetime = new AbortController()
    const closed = () => lifetime.abort()
    response.once('close', closed)
    response.setHeader('cache-control', 'no-store')
    response.setHeader('x-content-type-options', 'nosniff')
    response.setHeader('x-berry-request-id', requestId)
    response.setHeader('access-control-expose-headers', 'X-Berry-Request-Id')
    let observed = false
    const observation = () => {
      if (observed || !context.observed) return
      observed = true
      context.observed()
      response.write(': ' + observationReady + '\n\n')
    }
    const json = (value: unknown, status = 200) => {
      if (response.destroyed || response.writableEnded) return
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(value))
    }
    let timeout: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      if (response.headersSent) response.destroy()
      else json({error: request.method === 'GET' ? 'Machine observation timed out; the running work was not cancelled.'
        : 'Machine response timed out; the operation may have been accepted. Inspect its receipt or retry the same request identity.'}, 504)
      lifetime.abort(new Error('HTTP response allowance expired'))
    }, 15000)
    try {
      this.#readResources()
      if (this.#stopping || this.#draining || this.#resetting || !this.#machine.available) throw new HTTPError(503, 'Machine is unavailable')
      if (checkOrigin(request, response, context.port, context.path, this.#configuration.clientOrigin)) return
      const callback = authorizationCallback(context.path)
      if (request.method === 'GET' && callback && this.#resources.get(callback[1]!)?.callback) {
        if (context.path.length > 8192) throw new HTTPError(400, 'Authorization callback exceeds its allowance')
        const parameters = new URL(context.path, 'http://localhost').searchParams
        if ([...parameters.keys()].some(key => !['connection', 'state', 'code', 'iss', 'error', 'error_description'].includes(key) || parameters.getAll(key).length !== 1)) {
          throw new HTTPError(400, 'Unsupported authorization callback')
        }
        try {await this.#resources.get(callback[1]!)!.callback!(Object.fromEntries(parameters), lifetime.signal)}
        catch {throw new HTTPError(400, 'Authorization was not completed. Return to Berry and inspect the connection.')}
        response.writeHead(200, {'content-type': 'text/plain; charset=utf-8', 'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; frame-ancestors 'none'"})
        response.end('Connected. Return to Berry to continue.')
        return
      }
      checkBearer(request, this.#configuration.token)
      if (!context.path.startsWith('/') || context.path.startsWith('//') || context.path.length > 4096) throw new HTTPError(400, 'Invalid request URL')
      const application = serviceRoute(context.path)
      if (application) {
        route = 'services'
        const resource = this.#resources.get('services')
        if (!resource?.endpoint) throw new HTTPError(404, 'Application access is unavailable')
        await serveService(request, response, application, resource.endpoint.bind(resource), lifetime.signal)
        return
      }
      const url = new URL(context.path, 'http://localhost')
      let path: string[]
      try { path = url.pathname.slice(1).split('/').map(decodeURIComponent) }
      catch { throw new HTTPError(400, 'Invalid encoded path') }
      const [resource, id, action] = path
      // Only authored categories are logged. No request path segment, query,
      // callback code or capability is copied into diagnostics.
      route = logRoute(url.pathname)
      if (path.length > 3) throw new HTTPError(404, 'Unknown endpoint')
      // Background activation publishes some channels after the machine is
      // readable. Like an observation, only a request naming one joins it.
      if (resource === 'resources' && id && !this.#resources.has(id)) {await this.#prepare(lifetime.signal); this.#readResources()}
      const isPortRead = resource === 'ports' && id && request.method === 'GET' && (action === undefined || action === 'events')
      const isInstanceRead = resource === 'instances' && path.length === 1 && request.method === 'GET'
      const isHistoryRead = ['instances','executions'].includes(resource!) && id && action === 'history' && request.method === 'GET'
      const isCallRead = ['executions', 'instances'].includes(resource!) && id && action === 'calls' && request.method === 'GET'
      const isExport = resource === 'bundles' && path.length <= 2 && request.method === 'GET'
      const isWatch = resource === 'observations' && path.length === 1 && request.method === 'GET'
      if ([...url.searchParams.keys()].some(key => !(isPortRead || isInstanceRead || isHistoryRead || isCallRead || isExport || isWatch)
        || !(isWatch ? ['topics'] : isExport ? ['bytes', 'values'] : isHistoryRead ? ['before', 'after', 'around', 'limit', 'pending'] : isCallRead ? ['after', 'limit', 'details'] : ['after', 'limit']).includes(key) || url.searchParams.getAll(key).length !== 1)) {
        throw new HTTPError(400, 'Unexpected query parameters')
      }
      // Prepared openings wait for their own preparation through Machine/Agents.
      // Content IO, cancellation and original input receipts need only History.
      // Existing instances join their own preparation through the same owner.
      // Configuration changes still require the current complete catalog.
      const opening = resource === 'executions' && path.length === 1
        || resource === 'agents' && ['open', 'start'].includes(action ?? '')
        || resource === 'executions' && id !== undefined && ['messages', 'resume'].includes(action ?? '')
      if (request.method === 'POST' && !opening && !['resources', 'reset', 'files'].includes(resource!)
        && !(resource === 'bundles' && path.length === 1)
        && !['cancel', 'interrupt'].includes(action ?? '') && !(resource === 'machine' && id === 'stop'))
        await this.#prepare(lifetime.signal)
      if (isWatch) {
        const topics = (url.searchParams.get('topics') ?? '').split(',')
        if (!topics.length || topics.length > 64 || new Set(topics).size !== topics.length
          || topics.some(topic => topic !== 'machine' && !/^resources\/[a-z][a-z0-9-]{0,63}$/.test(topic))
          || request.headers['last-event-id']) throw new HTTPError(400, 'Use bounded unique observation topics without a replay cursor')
        const sources = new Map<string, (signal: AbortSignal) => AsyncIterable<unknown>>()
        for (const topic of topics) {
          if (topic === 'machine') sources.set(topic, signal => this.#observeInfo(signal))
          else sources.set(topic, signal => this.#observeResource(topic.slice(10), signal))
        }
        clearTimeout(timeout); timeout = undefined
        response.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8'})
        const initial = new Set(topics)
        for await (const item of watch(sources, lifetime.signal)) {
          const {name} = item, failed = 'failure' in item
          if (failed) this.#log.emit('warn', 'http.observation-failed', {...logError(item.failure), route: 'observations'})
          const data = `event: ${failed ? 'unavailable/' : ''}${name}\ndata: ${failed ? 'null' : JSON.stringify(item.value)}\n\n`
          if (Buffer.byteLength(data) > 2_097_152) throw new Error('Observation exceeds 2 MiB')
          if (!response.write(data)) await once(response, 'drain', {signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)])})
          initial.delete(name)
          if (!initial.size) observation()
        }
        response.end()
      } else if (resource === 'machine' && path.length === 1 && request.method === 'GET') {
        json(this.#info())
      } else if (resource === 'machine' && id === 'events' && path.length === 2 && request.method === 'GET') {
        if (request.headers['last-event-id']) throw new HTTPError(400, 'Machine observations have no replay cursor')
        clearTimeout(timeout); timeout = undefined
        response.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8'})
        for await (const info of this.#observeInfo(lifetime.signal)) {
          const data = `data: ${JSON.stringify(info)}\n\n`
          if (Buffer.byteLength(data) > 2_097_152) throw new Error('Machine observation exceeds 2 MiB')
          if (!response.write(data)) await once(response, 'drain', {signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)])})
          observation()
        }
        response.end()
      } else if (resource === 'machine' && id === 'stop' && path.length === 2 && request.method === 'POST' && this.#stopWhenIdle) {
        const input = object(await body(request), ['machineId', 'generation'])
        if (input.machineId !== this.#machine.id || !Number.isSafeInteger(input.generation))
          throw new HTTPError(409, 'Shutdown requires the original machine and generation')
        lifetime.signal.throwIfAborted()
        const accepted = await this.#operation(() => this.#stopWhenIdle!(input.generation as number))
        json({machineId: this.#machine.id, generation: input.generation, accepted}, accepted ? 202 : 409)
      } else if (resource === 'targets' && path.length === 1 && request.method === 'GET') {
        json({items: this.#machine.targets})
      } else if (resource === 'files' && path.length === 1 && request.method === 'POST') {
        clearTimeout(timeout)
        timeout = setTimeout(() => {
          json({error: 'File upload allowance expired; inspect retained results before repeating the transfer.'}, 504)
          lifetime.abort(new Error('File upload allowance expired'))
        }, 300000)
        json(await this.#operation(() => receiveFile(value => this.#machine.retain(value), request, lifetime.signal)))
      } else if (resource === 'files' && id && path.length === 2 && ['GET', 'HEAD'].includes(request.method!)) {
        response.setHeader('access-control-expose-headers', 'X-Berry-Request-Id, Content-Length, Content-Range, Content-Disposition, Accept-Ranges, ETag')
        await this.#operation(() => serveFile(root => this.#machine.value(root), id, request, response, lifetime.signal, () => {
          clearTimeout(timeout)
          timeout = undefined
        }))
      } else if (resource === 'bundles' && path.length === 1 && request.method === 'POST') {
        const bytes = await bodyBytes(request, bundleLimits.bytes)
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        json({root: await this.#operation(() => this.#machine.admit(bytes))})
      } else if (resource === 'bundles' && id && action === 'inspection' && path.length === 3 && ['GET', 'POST'].includes(request.method!)) {
        const data = request.method === 'POST' ? object(await body(request), ['connections']) : {}
        json(await this.#operation(() => this.#machine.inspectBundle(id, data.connections as Readonly<Record<string, string>> | undefined)))
      } else if (isExport) {
        const allowance = {bytes: integer(url.searchParams.get('bytes'), bundleLimits.bytes), values: integer(url.searchParams.get('values'), bundleLimits.values)}
        const stream = await this.#operation(async () => { validateBundleLimits(allowance); return this.#machine.exportStream(id, allowance) })
        const first = await this.#operation(() => stream.next())
        clearTimeout(timeout)
        timeout = undefined
        response.writeHead(200, {'content-type': 'application/json'})
        try {
          const write = async (chunk: Uint8Array) => {
            if (!response.write(chunk)) await once(response, 'drain', {signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)])})
          }
          if (!first.done) await write(first.value)
          for await (const chunk of stream) { lifetime.signal.throwIfAborted(); await write(chunk) }
          response.end()
        } finally { await stream.return?.(undefined) }
      } else if (resource === 'preparations' && path.length === 1 && request.method === 'POST') {
        const data = object(await body(request), ['root', 'permissions', 'connections'])
        if (typeof data.root !== 'string' || !Array.isArray(data.permissions) || data.permissions.some(id => typeof id !== 'string')) throw new HTTPError(400, 'Preparation requires root and permissions')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const root = await this.#operation(async () => this.#machine.prepare(await this.#machine.export(data.root as string), data.permissions as string[], data.connections as Readonly<Record<string, string>> | undefined))
        json(this.#machine.installations.find(item => item.root === root))
      } else if (resource === 'preparations' && path.length === 1 && request.method === 'GET') {
        json({items: this.#machine.installations})
      } else if (resource === 'installations' && path.length === 1 && request.method === 'GET') {
        json({selections: this.#machine.selections})
      } else if (resource === 'installations' && id && path.length === 2 && request.method === 'POST') {
        const data = object(await body(request), ['version', 'root', 'dryRun', 'review', 'permissions', 'connections'])
        if (!Number.isSafeInteger(data.version) || Number(data.version) < 0 || data.root !== null && typeof data.root !== 'string'
          || data.dryRun !== undefined && data.dryRun !== true || data.review !== undefined && typeof data.review !== 'string'
          || data.permissions !== undefined && (!Array.isArray(data.permissions) || data.permissions.some(id => typeof id !== 'string')
            || data.root === null || !data.dryRun && data.review === undefined)
          || data.connections !== undefined && data.permissions === undefined)
          throw new HTTPError(400, 'Selection requires version and root or null; dryRun reviews without selecting, and review applies the exact reviewed change')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const change = {id, version: data.version as number, root: data.root as string | null,
          ...(data.permissions === undefined ? {} : {permissions: data.permissions as string[]}),
          ...(data.connections === undefined ? {} : {connections: data.connections as Readonly<Record<string, string>>})}
        json(await this.#operation(async () => data.dryRun ? await this.#machine.reviewInstallation(change)
          : data.review !== undefined ? this.#machine.updateInstallation(change, data.review as string)
          : this.#machine.selectInstallation(id, change.version, change.root)))
      } else if (resource === 'calls' && path.length === 1 && request.method === 'GET') {
        json(this.#machine.unresolvedCalls)
      } else if (resource === 'calls' && id && action === 'reconcile' && request.method === 'POST') {
        const data = object(await body(request), ['reason'])
        if (typeof data['reason'] !== 'string') throw new HTTPError(400, 'Reconciliation requires a reason')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        await this.#operation(() => this.#machine.reconcile(id, data['reason'] as string))
        json({ unresolvedCalls: this.#machine.unresolvedCalls })
      } else if (resource === 'agents' && id && action === 'open' && request.method === 'POST') {
        const data = object(await body(request), ['input'])
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const agent = this.#agents.list().find(agent => agent.id === id)
        if (!agent?.conversation) throw new HTTPError(403, 'Agent does not expose a conversation')
        if (!agent.available && !agent.preparing) throw new HTTPError(409, agent.reason ?? 'Agent is unavailable')
        const executionId = await this.#agents.open(id, data.input, lifetime.signal)
        json({ machineId: this.#machine.id, executionId }, 202)
      } else if (resource === 'instances' && path.length === 1 && request.method === 'GET') {
        json(await this.#agents.instances(integer(url.searchParams.get('after'), 0), integer(url.searchParams.get('limit'), 64)) satisfies {items: readonly Instance[]; cursor: number; more: boolean})
      } else if (resource === 'instances' && id && action === 'settings' && path.length === 3 && request.method === 'GET') {
        json(await this.#operation(() => this.#agents.settings(id)))
      } else if (resource === 'instances' && id && action === 'settings' && path.length === 3 && request.method === 'POST') {
        const data = object(await body(request), ['version', 'permissions', 'machineId', 'generation'])
        if (!Number.isSafeInteger(data.version) || Number(data.version) < 0 || !Array.isArray(data.permissions)
          || data.permissions.length > 512 || data.permissions.some(id => typeof id !== 'string' || !id || id.length > 1024)
          || data.machineId !== undefined && (typeof data.machineId !== 'string' || !Number.isSafeInteger(data.generation))
          || data.generation !== undefined && data.machineId === undefined)
          throw new HTTPError(400, 'Conversation settings require a version and explicit Tool permissions')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        if (data.machineId !== undefined && (data.machineId !== this.#machine.id || data.generation !== this.#machine.generation))
          throw new HTTPError(409, 'Conversation settings belong to a different machine generation')
        json(await this.#operation(() => this.#agents.configure(id, Number(data.version), data.permissions as string[], lifetime.signal)))
      } else if (resource === 'instances' && id && action === 'update' && request.method === 'POST') {
        const data = object(await body(request), ['executionId', 'preparation', 'dryRun', 'review', 'resetState', 'input'])
        if (typeof data.executionId !== 'string' || typeof data.preparation !== 'string' || data.resetState !== undefined && data.resetState !== true
          || data.dryRun !== undefined && data.dryRun !== true || data.review !== undefined && typeof data.review !== 'string'
          || (data.dryRun === true) === (typeof data.review === 'string')) throw new HTTPError(400, 'Review the exact execution and selected preparation before updating the conversation')
        json(await this.#operation(async () => data.dryRun
          ? this.#agents.reviewContinuation(id, data.executionId as string, data.preparation as string, data.resetState === true, data.input as Json | undefined)
          : {executionId: await this.#agents.updateContinuation(id, data.executionId as string, data.preparation as string, data.review as string, data.resetState === true, data.input as Json | undefined)}))
      } else if (resource === 'executions' && id && action === 'messages' && request.method === 'POST') {
        const data = object(await body(request), ['messages'])
        if (!Array.isArray(data.messages) || data.messages.length !== 1) throw new HTTPError(400, 'Execution input requires one original message')
        const message = data.messages[0] as Message
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        json(await this.#operation(async () => {
          // Child work retains its admitted lifetime; input cannot detach it
          // into a new root. Public roots use Control's continuation receipts.
          if (this.#machine.inspect(id).parentCallId !== null)
            return {executionId: id, sequence: await this.#machine.send(id, message)}
          const initial = this.#machine.queries.first(id)
          this.#agents.instance(initial)
          const {timeout, ...limits} = this.#configuration.limits
          return this.#agents.sendInput(initial, message, {...limits, deadline: this.#clock.now() + timeout}, lifetime.signal)
        }))
      } else if (resource === 'instances' && id && path.length === 2 && request.method === 'GET') {
        json(await this.#agents.describe(id))
      } else if (isHistoryRead && id) {
        const options = Object.fromEntries(['before', 'after', 'around', 'limit'].filter(key => url.searchParams.has(key))
          .map(key => [key, integer(url.searchParams.get(key), 0)]))
        const pending = url.searchParams.get('pending') ?? undefined
        if (pending !== undefined && (!pending || pending.length > 256)) throw new HTTPError(400, 'Invalid pending input identity')
        if(resource==='instances')json(await this.#agents.history(id, options, pending) satisfies HistoryPage)
        else json({...await this.#machine.queries.messages(id,options),execution:await this.#machine.status(this.#machine.queries.latest(id)),
          ...(pending===undefined?{}:{receipt:this.#machine.queries.inputReceipt(id,pending)})} satisfies HistoryPage)
      } else if (resource === 'agents' && id && action === 'start' && request.method === 'POST') {
        const data = object(await body(request), ['requestId', 'input'])
        if (typeof data.requestId !== 'string') throw new HTTPError(400, 'Instance creation requires requestId')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const instanceId = await this.#agents.start(id, data.input, data.requestId, lifetime.signal)
        json({ machineId: this.#machine.id, instanceId, executionId: this.#agents.instance(instanceId).executionId }, 202)
      } else if (resource === 'reset' && path.length === 1 && request.method === 'POST' && this.#reset) {
        const value = object(await body(request), ['generation'])
        lifetime.signal.throwIfAborted()
        if (this.#resetting || value.generation !== this.#machine.generation) throw new HTTPError(409, 'Machine generation changed')
        this.#reset()
        this.#resetting = true
        // A lost acknowledgement never cancels the persisted reset intent.
        json({ resetting: true }, 202)
        setImmediate(() => { void this.close() })
      } else if (resource === 'resources' && id && this.#resources.has(id)) {
        const target = this.#resources.get(id)!
        if (action === undefined && request.method === 'GET') json(await target.read(lifetime.signal))
        else if (action === undefined && request.method === 'POST') {
          const value = await body(request) as Json
          if (id === 'account' && isObject(value)
            && ['providers', 'signin', 'signup', 'session', 'refresh', 'resume', 'models'].includes(String(value.action))) operation = String(value.action)
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          json(await target.send(value, lifetime.signal))
        }
        else if (action === 'events' && (request.method === 'GET' || request.method === 'POST' && target.stream)) {
          if (request.headers['last-event-id']) throw new HTTPError(400, 'Resource observations have no replay cursor')
          const stream = request.method === 'POST'
            ? target.stream!(await body(request) as Json, lifetime.signal) : target.subscribe(lifetime.signal)
          // Validate/admit before committing streaming headers; HTTP failures
          // remain distinguishable from a started protocol run.
          const iterator = stream[Symbol.asyncIterator]()
          try {
            const first = request.method === 'POST' ? await iterator.next() : undefined
            clearTimeout(timeout)
            timeout = undefined
            response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
            let item = first ?? await iterator.next()
            while (!item.done) {
              const data = `data: ${JSON.stringify(item.value)}\n\n`
              if (Buffer.byteLength(data) > 2_097_152) throw new Error('Resource observation exceeds 2 MiB')
              if (!response.write(data)) await once(response, 'drain', { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]) })
              if (request.method === 'GET') observation()
              item = await iterator.next()
            }
            response.end()
          } finally { await iterator.return?.() }
        } else throw new HTTPError(404, 'Unknown resource endpoint')
      } else if (resource === 'executions' && path.length === 1 && request.method === 'POST') {
        const value = object(await body(request), ['requestId', 'input', 'root', 'entry'])
        if (typeof value.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.requestId)) throw new HTTPError(400, 'Invalid requestId')
        const explicit = value.root !== undefined || value.entry !== undefined
        if (explicit && (typeof value.root !== 'string' || typeof value.entry !== 'string')) throw new HTTPError(400, 'Invocation requires a prepared root and export entry')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const {timeout, ...limits} = this.#configuration.limits
        const executionId = await this.#operation(() => explicit
          ? this.#machine.invoke(value.root as string, value.entry as string, value.input, {...limits, deadline: this.#clock.now() + timeout},
            `instance:${address(['invoke', value.root!, value.entry!, value.requestId!]).slice(7)}`, undefined, lifetime.signal)
          : this.#agents.startEntry(value.input, value.requestId as string, lifetime.signal))
        json({ machineId: this.#machine.id, executionId }, 202)
      } else if (resource === 'executions' && id && request.method === 'POST' && action === 'resume') {
        object(await body(request), [])
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const executionId = await this.#agents.resume(id, lifetime.signal)
        json({ machineId: this.#machine.id, executionId }, 202)
      } else if (isCallRead && id) {
        try { this.#machine.inspect(id) } catch { throw new HTTPError(404, 'Execution not found') }
        if (resource === 'instances') this.#agents.instance(id)
        const details = url.searchParams.get('details'), limit = integer(url.searchParams.get('limit'), 128)
        if (details !== null && (details !== 'true' || limit !== 1)) throw new HTTPError(400, 'Call details require one selected call')
        json(await this.#machine.observe(id, {signal: lifetime.signal,
          ...(resource === 'instances' ? {chain: true} : {}),
          // Explicit, one-call inspection keeps ordinary polling small and
          // never publishes private model request/continuation payloads.
          ...(details ? {details: {exclude: ['generate', 'classify']}} : {}),
          after: integer(url.searchParams.get('after'), 0), limit}) satisfies Observation)
      } else if (resource === 'executions' && id && action === 'workspace' && request.method === 'GET') {
        json(await this.#agents.workspace(id))
      } else if (resource === 'executions' && id && action === 'status' && request.method === 'GET') {
        try { json(await this.#machine.status(id) satisfies ExecutionStatus) } catch { throw new HTTPError(404, 'Execution not found') }
      } else if (resource === 'executions' && id && (request.method === 'GET' && action === undefined || request.method === 'POST' && (action === 'cancel' || action === 'interrupt'))) {
        try { this.#machine.inspect(id) } catch { throw new HTTPError(404, 'Execution not found') }
        if (action === 'cancel' || action === 'interrupt') {
          object(await body(request), [])
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          if (action === 'interrupt') await this.#machine.interrupt(id)
          else await this.#machine.cancel(id)
        }
        json(await this.#machine.details(id))
      } else if (resource === 'values' && id && path.length === 2 && request.method === 'GET') {
        let value: Json
        try { value = await this.#machine.value(id) } catch { throw new HTTPError(404, 'Value not found') }
        json(value)
      } else if (resource === 'ports' && id && action === 'messages' && request.method === 'POST') {
        const value = object(await body(request), ['messages'])
        if (!Array.isArray(value.messages)) throw new HTTPError(400, 'Expected messages array')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        json({ sequences: await this.#machine.sendBatch(id, value.messages as readonly Message[]) })
      } else if (isPortRead && id) {
        const last = request.headers['last-event-id']
        if (last !== undefined && (typeof last !== 'string' || action !== 'events')) throw new HTTPError(400, 'Invalid Last-Event-ID')
        const after = integer(url.searchParams.get('after'), integer(last ?? null, 0))
        if (last !== undefined && integer(last, 0) !== after) throw new HTTPError(400, 'Conflicting stream cursors')
        const limit = integer(url.searchParams.get('limit'), 64)
        if (action === undefined) json(await this.#machine.read(id, after, limit))
        else {
          const stream = this.#machine.subscribe(id, { signal: lifetime.signal, after, limit })
          clearTimeout(timeout)
          timeout = undefined
          response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
          for await (const page of stream) {
            const data = `id: ${page.cursor}\ndata: ${JSON.stringify(page)}\n\n`
            if (!response.write(data)) {
              await once(response, 'drain', { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]) })
            }
            if (!page.more) observation()
          }
          response.end()
        }
      } else throw new HTTPError(404, 'Unknown endpoint')
    } catch (error) {
      if (response.writableEnded) { /* A timeout already sent its diagnostic. */ }
      else if (response.headersSent || response.destroyed) response.destroy()
      else {
        response.setHeader('connection', 'close')
        const status = !this.#machine.available ? 503 : error instanceof HTTPError ? error.status : 409
        json({ error: error instanceof HTTPError ? error.message : status === 503 ? 'Machine is unavailable; reopen to recover' : 'Machine rejected the operation' }, status)
      }
      if (!this.#machine.available && !this.#machine.quiescing && !this.#stopping) this.#fail(new Error('Machine stopped after an uncertain operation'))
    } finally {
      clearTimeout(timeout)
      lifetime.abort()
      response.removeListener('close', closed)
      this.#responses.delete(response)
    }
  }

  async #operation<T>(action: () => Promise<T>): Promise<T> {
    try { return await action() }
    catch (error) {
      if (!this.#machine.available) throw error
      throw new HTTPError(409, error instanceof Error ? error.message : 'Machine rejected the operation')
    }
  }
}
