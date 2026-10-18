import type {IncomingMessage, ServerResponse} from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { Machine } from '../machine/machine.ts'
import { sessionRequest, type Agents } from '../machine/agents.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import type { Message } from '../machine/ports/port.ts'
import type { HostChannel } from './channel.ts'
import {observationReady} from './channel.ts'
import { HTTPError, object, body, bodyBytes } from './request.ts'
import { bundleLimits, validateBundleLimits } from '../machine/memory/bundle.ts'
import {matchRoute, routes, transferLimits, responseHeaders, type RouteId, type RouteMatch} from './routes.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import type { Clock } from '../machine/control/clock.ts'
import type {MachineInfo, MachineWork, HistoryIdentity, ExecutionStatus, Thread, HistoryPage, Observation} from './protocol.ts'
import {serveFile, receiveFile} from './files.ts'
import {Logger, logError, logRoute} from '../utils/log.ts'
import {serviceRoute, serveService} from './service-proxy.ts'
import {Listener} from './listener.ts'
import {checkBearer, checkOrigin, authorizationCallback} from './admission.ts'
import {isObject} from '../utils/object.ts'
import {watch} from './watch.ts'

// An accepted event stream answers at once: its headers leave before its first
// event, so a reader knows it is connected while nothing has happened yet.
// Node otherwise holds them until the first write, and a reader that left in
// that wait cancelled a request that had no answer.
// A quiet stream is still open. Intermediaries end idle bodies (Node's fetch,
// which carries the desktop's window streams, after 300 s), so every stream
// carries a comment line every 15 s, as the HTML event stream format advises.
function startEvents(response: ServerResponse): void {
  response.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8'})
  response.flushHeaders()
  const beat = setInterval(() => {if (!response.writableEnded && !response.destroyed) response.write(':\n\n')}, 15000)
  beat.unref()
  response.once('close', () => clearInterval(beat))
}

export type RequestContext = Readonly<{port: number; path: string; observed?: () => void}>

export type Configuration = Readonly<{
  token: string
  limits: Omit<Limits, 'deadline'> & Readonly<{timeout: number}>
  clientOrigin?: string
  bind?: 'loopback' | 'all-ipv4'
}>

// Each event of a machine, observation or resource stream stays within one
// published allowance; a port page is bounded by its requested limit instead.
async function event(response: ServerResponse, data: string, signal: AbortSignal): Promise<void> {
  if (Buffer.byteLength(data) > transferLimits.event) throw new Error('Observation event exceeds its allowance')
  if (!response.write(data)) await once(response, 'drain', {signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])})
}

function published(method: string, pathname: string): RouteMatch | undefined {
  try {return matchRoute(method, pathname)} catch {throw new HTTPError(400, 'Invalid encoded path')}
}
const callbackParameters = routes.find(route => route.id === 'resources.callback')!.query
// Opening or continuing an agent joins its preparation. Prepared openings wait
// for their own preparation through Machine/Agents; content IO, cancellation
// and original input receipts need only History, and existing sessions join
// their own preparation through the same owner. Configuration changes still
// require the current complete catalog. Reads and account actions are served
// from what is already open.
const opening: ReadonlySet<RouteId> = new Set(['agents.open', 'agents.start', 'threads.messages'])
const catalog: ReadonlySet<RouteId> = new Set(['bundles.inspect', 'preparations.create', 'installations.update', 'calls.reconcile', 'ports.messages'])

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
  readonly #demand = Promise.withResolvers<void>()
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
      this.#demand.resolve()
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

  /** Settles when a request first waits for initialization or opens or
   * continues an agent, or when this server closes. */
  get demanded(): Promise<void> {return this.#demand.promise}

  async #prepare(signal: AbortSignal): Promise<void> {
    this.#demand.resolve()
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
    response.setHeader('access-control-expose-headers', responseHeaders.join(', '))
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
    try {
      this.#readResources()
      if (this.#stopping || this.#draining || this.#resetting || !this.#machine.available) throw new HTTPError(503, 'Machine is unavailable')
      if (checkOrigin(request, response, context.port, context.path, this.#configuration.clientOrigin)) return
      const callback = authorizationCallback(context.path)
      if (request.method === 'GET' && callback && this.#resources.get(callback[1]!)?.callback) {
        if (context.path.length > 8192) throw new HTTPError(400, 'Authorization callback exceeds its allowance')
        const parameters = new URL(context.path, 'http://localhost').searchParams
        if ([...parameters.keys()].some(key => !callbackParameters.includes(key) || parameters.getAll(key).length !== 1)) {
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
      // An application path is checked as sent, before URL normalization could
      // resolve its dot segments into another operation.
      const application = serviceRoute(context.path)
      const url = new URL(context.path, 'http://localhost'), matched = published(request.method ?? '', url.pathname)
      // Only authored categories are logged. No request path segment, query,
      // callback code or capability is copied into diagnostics.
      route = application ? 'services' : logRoute(url.pathname)
      if (!matched) throw new HTTPError(404, 'Unknown endpoint')
      const {params} = matched, id = matched.route.id
      if (matched.route.response !== 'application' && [...url.searchParams.keys()]
        .some(key => !matched.route.query.includes(key) || url.searchParams.getAll(key).length !== 1)) throw new HTTPError(400, 'Unexpected query parameters')
      // Background activation publishes some channels after the machine is
      // readable. Like an observation, only a request naming one joins it.
      if (params.resource !== undefined && !this.#resources.has(params.resource)) {await this.#prepare(lifetime.signal); this.#readResources()}
      if (opening.has(id)) this.#demand.resolve()
      if (catalog.has(id)) await this.#prepare(lifetime.signal)
      switch (id) {
        case 'services.get': case 'services.head': case 'services.options': case 'services.post':
        case 'services.put': case 'services.patch': case 'services.delete': {
          const resource = this.#resources.get('services')
          if (!application || !resource?.endpoint) throw new HTTPError(404, 'Application access is unavailable')
          await serveService(request, response, application, resource.endpoint.bind(resource), lifetime.signal)
          break
        }
        case 'observations.watch': {
          const topics = (url.searchParams.get('topics') ?? '').split(',')
          if (!topics.length || topics.length > 64 || new Set(topics).size !== topics.length
            || topics.some(topic => topic !== 'machine' && !/^resources\/[a-z][a-z0-9-]{0,63}$/.test(topic))
            || request.headers['last-event-id']) throw new HTTPError(400, 'Use bounded unique observation topics without a replay cursor')
          const sources = new Map<string, (signal: AbortSignal) => AsyncIterable<unknown>>()
          for (const topic of topics) {
            if (topic === 'machine') sources.set(topic, signal => this.#observeInfo(signal))
            else sources.set(topic, signal => this.#observeResource(topic.slice(10), signal))
          }
          startEvents(response)
          const initial = new Set(topics)
          for await (const item of watch(sources, lifetime.signal)) {
            const {name} = item, failed = 'failure' in item
            if (failed) this.#log.emit('warn', 'http.observation-failed', {...logError(item.failure), route: 'observations'})
            await event(response, `event: ${failed ? 'unavailable/' : ''}${name}\ndata: ${failed ? 'null' : JSON.stringify(item.value)}\n\n`, lifetime.signal)
            initial.delete(name)
            if (!initial.size) observation()
          }
          response.end()
          break
        }
        case 'machine.get':
          json(this.#info())
          break
        case 'machine.work':
          json(await this.#operation(() => this.#machine.work()) satisfies MachineWork)
          break
        case 'machine.history': {
          const revision = integer(params.revision!, 0)
          let identity: HistoryIdentity
          try { identity = this.#machine.history(revision) } catch { throw new HTTPError(404, 'History has no such revision in this generation') }
          json(identity)
          break
        }
        case 'machine.events':
          if (request.headers['last-event-id']) throw new HTTPError(400, 'Machine observations have no replay cursor')
          startEvents(response)
          for await (const info of this.#observeInfo(lifetime.signal)) {
            await event(response, `data: ${JSON.stringify(info)}\n\n`, lifetime.signal)
            observation()
          }
          response.end()
          break
        case 'machine.stop': {
          if (!this.#stopWhenIdle) throw new HTTPError(404, 'Unknown endpoint')
          const input = object(await body(request), ['machineId', 'generation'])
          if (input.machineId !== this.#machine.id || !Number.isSafeInteger(input.generation))
            throw new HTTPError(409, 'Shutdown requires the original machine and generation')
          lifetime.signal.throwIfAborted()
          const accepted = await this.#operation(() => this.#stopWhenIdle!(input.generation as number))
          json({machineId: this.#machine.id, generation: input.generation, accepted}, accepted ? 202 : 409)
          break
        }
        case 'machine.reset': {
          if (!this.#reset) throw new HTTPError(404, 'Unknown endpoint')
          const value = object(await body(request), ['generation'])
          lifetime.signal.throwIfAborted()
          if (this.#resetting || value.generation !== this.#machine.generation) throw new HTTPError(409, 'Machine generation changed')
          this.#reset()
          this.#resetting = true
          // A lost acknowledgement never cancels the persisted reset intent.
          json({ resetting: true }, 202)
          setImmediate(() => { void this.close() })
          break
        }
        case 'targets.list':
          json({items: this.#machine.targets})
          break
        case 'files.create':
          json(await this.#operation(() => receiveFile(value => this.#machine.retain(value), request, lifetime.signal)))
          break
        case 'files.get': case 'files.head':
          await this.#operation(() => serveFile(root => this.#machine.value(root), params.file!, request, response, lifetime.signal))
          break
        case 'bundles.create': {
          const bytes = await bodyBytes(request, transferLimits.bundle)
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          json({root: await this.#operation(() => this.#machine.admit(bytes))})
          break
        }
        case 'bundles.inspection': case 'bundles.inspect': {
          const data = request.method === 'POST' ? object(await body(request), ['connections']) : {}
          json(await this.#operation(() => this.#machine.inspectBundle(params.bundle!, data.connections as Readonly<Record<string, string>> | undefined)))
          break
        }
        case 'bundles.export': case 'bundles.get': {
          const allowance = {bytes: integer(url.searchParams.get('bytes'), transferLimits.bundle), values: integer(url.searchParams.get('values'), bundleLimits.values)}
          const stream = await this.#operation(async () => { validateBundleLimits(allowance); return this.#machine.exportStream(params.bundle, allowance) })
          const first = await this.#operation(() => stream.next())
          response.writeHead(200, {'content-type': 'application/json'})
          try {
            const write = async (chunk: Uint8Array) => {
              if (!response.write(chunk)) await once(response, 'drain', {signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)])})
            }
            if (!first.done) await write(first.value)
            for await (const chunk of stream) { lifetime.signal.throwIfAborted(); await write(chunk) }
            response.end()
          } finally { await stream.return?.(undefined) }
          break
        }
        case 'preparations.create': {
          const data = object(await body(request), ['root', 'permissions', 'connections'])
          if (typeof data.root !== 'string' || !Array.isArray(data.permissions) || data.permissions.some(id => typeof id !== 'string')) throw new HTTPError(400, 'Preparation requires root and permissions')
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          const root = await this.#operation(async () => this.#machine.prepare(await this.#machine.export(data.root as string), data.permissions as string[], data.connections as Readonly<Record<string, string>> | undefined))
          json(this.#machine.installations.find(item => item.root === root))
          break
        }
        case 'preparations.list':
          json({items: this.#machine.installations})
          break
        case 'installations.list':
          json({selections: this.#machine.selections})
          break
        case 'installations.update': {
          const installation = params.installation!
          const data = object(await body(request), ['version', 'root', 'dryRun', 'review', 'permissions', 'connections'])
          if (!Number.isSafeInteger(data.version) || Number(data.version) < 0 || data.root !== null && typeof data.root !== 'string'
            || data.dryRun !== undefined && data.dryRun !== true || data.review !== undefined && typeof data.review !== 'string'
            || data.permissions !== undefined && (!Array.isArray(data.permissions) || data.permissions.some(id => typeof id !== 'string')
              || data.root === null || !data.dryRun && data.review === undefined)
            || data.connections !== undefined && data.permissions === undefined)
            throw new HTTPError(400, 'Selection requires version and root or null; dryRun reviews without selecting, and review applies the exact reviewed change')
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          const change = {id: installation, version: data.version as number, root: data.root as string | null,
            ...(data.permissions === undefined ? {} : {permissions: data.permissions as string[]}),
            ...(data.connections === undefined ? {} : {connections: data.connections as Readonly<Record<string, string>>})}
          json(await this.#operation(async () => data.dryRun ? await this.#machine.reviewInstallation(change)
            : data.review !== undefined ? this.#machine.updateInstallation(change, data.review as string)
            : this.#machine.selectInstallation(installation, change.version, change.root)))
          break
        }
        case 'calls.list':
          json(this.#machine.unresolvedCalls)
          break
        case 'calls.reconcile': {
          const data = object(await body(request), ['reason'])
          if (typeof data['reason'] !== 'string') throw new HTTPError(400, 'Reconciliation requires a reason')
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          await this.#operation(() => this.#machine.reconcile(params.call!, data['reason'] as string))
          json({ unresolvedCalls: this.#machine.unresolvedCalls })
          break
        }
        case 'agents.open': {
          const data = object(await body(request), ['input'])
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          const agent = this.#agents.list().find(agent => agent.id === params.agent)
          if (!agent?.conversation) throw new HTTPError(403, 'Agent does not expose a conversation')
          if (!agent.available && !agent.preparing) throw new HTTPError(409, agent.reason ?? 'Agent is unavailable')
          const executionId = await this.#agents.open(agent.id, data.input, lifetime.signal)
          json({ machineId: this.#machine.id, sessionId: this.#machine.queries.thread(executionId), executionId }, 202)
          break
        }
        case 'agents.start': {
          const data = object(await body(request), ['requestId', 'input'])
          if (typeof data.requestId !== 'string') throw new HTTPError(400, 'A new session requires requestId')
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          const sessionId = await this.#agents.start(params.agent!, data.input, data.requestId, lifetime.signal)
          json({ machineId: this.#machine.id, sessionId, executionId: this.#agents.session(sessionId).executionId }, 202)
          break
        }
        case 'sessions.list':
          json(await this.#agents.sessions(integer(url.searchParams.get('after'), 0), integer(url.searchParams.get('limit'), 64)))
          break
        case 'sessions.create': {
          const value = object(await body(request), ['requestId', 'input', 'root', 'entry'])
          if (typeof value.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.requestId)) throw new HTTPError(400, 'Invalid requestId')
          const explicit = value.root !== undefined || value.entry !== undefined
          if (explicit && (typeof value.root !== 'string' || typeof value.entry !== 'string')) throw new HTTPError(400, 'Invocation requires a prepared root and export entry')
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          const {timeout, ...limits} = this.#configuration.limits
          const executionId = await this.#operation(() => explicit
            ? this.#machine.invoke(value.root as string, value.entry as string, value.input, {...limits, deadline: this.#clock.now() + timeout},
              sessionRequest(['invoke', value.root!, value.entry!, value.requestId!]), undefined, lifetime.signal)
            : this.#agents.startEntry(value.input, value.requestId as string, lifetime.signal))
          json({ machineId: this.#machine.id, sessionId: executionId, executionId }, 202)
          break
        }
        case 'threads.messages': {
          // The person's client admits the person's messages; another sender states its own provenance.
          const data = object(await body(request), ['messages'])
          if (!Array.isArray(data.messages) || data.messages.length !== 1) throw new HTTPError(400, 'Thread input requires one original message')
          const message = data.messages[0] as Message
          if (isObject(message) && message.source !== undefined) throw new HTTPError(400, 'A person\'s message carries no source')
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          json(await this.#operation(async () => {
            const {timeout, ...limits} = this.#configuration.limits
            return this.#agents.send(params.thread!, message, {...limits, deadline: this.#clock.now() + timeout}, lifetime.signal)
          }))
          break
        }
        case 'threads.get':
          json(await this.#agents.describe(params.thread!) satisfies Thread)
          break
        case 'threads.interrupt': case 'threads.close': {
          // Any thread can be stopped, including technical work such as a
          // scheduled run of an export that is no public session.
          const thread = params.thread!
          object(await body(request), [])
          try { if (this.#machine.queries.thread(thread) !== thread) throw new Error('Not a thread') } catch { throw new HTTPError(404, 'Thread not found') }
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          await this.#operation(() => id === 'threads.close' ? this.#machine.closeThread(thread) : this.#machine.interrupt(this.#machine.queries.latest(thread)))
          json(await this.#machine.status(this.#machine.queries.latest(thread)) satisfies ExecutionStatus)
          break
        }
        case 'threads.history': case 'executions.history': {
          const options = Object.fromEntries(['before', 'after', 'around', 'limit'].filter(key => url.searchParams.has(key))
            .map(key => [key, integer(url.searchParams.get(key), 0)]))
          const pending = url.searchParams.get('pending') ?? undefined
          if (pending !== undefined && (!pending || pending.length > 256)) throw new HTTPError(400, 'Invalid pending input identity')
          if (id === 'threads.history') json(await this.#agents.history(params.thread!, options, pending) satisfies HistoryPage)
          else {
            const execution = params.execution!
            json({...await this.#machine.queries.messages(execution, options), execution: await this.#machine.status(this.#machine.queries.latest(execution)),
              ...(pending === undefined ? {} : {receipt: this.#machine.queries.inputReceipt(execution, pending)})} satisfies HistoryPage)
          }
          break
        }
        case 'threads.calls': case 'executions.calls': {
          const target = params.thread ?? params.execution!
          try { this.#machine.inspect(target) } catch { throw new HTTPError(404, 'Execution not found') }
          if (id === 'threads.calls') this.#agents.thread(target)
          const details = url.searchParams.get('details'), limit = integer(url.searchParams.get('limit'), 128)
          if (details !== null && (details !== 'true' || limit !== 1)) throw new HTTPError(400, 'Call details require one selected call')
          json(await this.#machine.observe(target, {signal: lifetime.signal,
            ...(id === 'threads.calls' ? {chain: true} : {}),
            // Explicit, one-call inspection keeps ordinary polling small and
            // never publishes private model request/continuation payloads.
            ...(details ? {details: {exclude: ['generate', 'classify']}} : {}),
            after: integer(url.searchParams.get('after'), 0), limit}) satisfies Observation)
          break
        }
        case 'executions.status':
          try { json(await this.#machine.status(params.execution!) satisfies ExecutionStatus) } catch { throw new HTTPError(404, 'Execution not found') }
          break
        case 'executions.get':
          try { this.#machine.inspect(params.execution!) } catch { throw new HTTPError(404, 'Execution not found') }
          json(await this.#machine.details(params.execution!))
          break
        case 'values.get': {
          let value: Json
          try { value = await this.#machine.value(params.value!) } catch { throw new HTTPError(404, 'Value not found') }
          json(value)
          break
        }
        case 'ports.messages': {
          const value = object(await body(request), ['messages'])
          if (!Array.isArray(value.messages)) throw new HTTPError(400, 'Expected messages array')
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          if ((value.messages as readonly Message[]).some(message => isObject(message) && message.source !== undefined)) throw new HTTPError(400, 'A person\'s message carries no source')
          json({ sequences: await this.#machine.sendBatch(params.port!, value.messages as readonly Message[]) })
          break
        }
        case 'ports.read': case 'ports.events': {
          const port = params.port!, last = request.headers['last-event-id']
          if (last !== undefined && (typeof last !== 'string' || id !== 'ports.events')) throw new HTTPError(400, 'Invalid Last-Event-ID')
          const after = integer(url.searchParams.get('after'), integer(last ?? null, 0))
          if (last !== undefined && integer(last, 0) !== after) throw new HTTPError(400, 'Conflicting stream cursors')
          const limit = integer(url.searchParams.get('limit'), 64)
          if (id === 'ports.read') json(await this.#machine.read(port, after, limit))
          else {
            const stream = this.#machine.subscribe(port, { signal: lifetime.signal, after, limit })
            startEvents(response)
            for await (const page of stream) {
              const data = `id: ${page.cursor}\ndata: ${JSON.stringify(page)}\n\n`
              if (!response.write(data)) {
                await once(response, 'drain', { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]) })
              }
              if (!page.more) observation()
            }
            response.end()
          }
          break
        }
        case 'resources.get': case 'resources.send': case 'resources.events': case 'resources.stream': case 'resources.callback': {
          const name = params.resource!, target = this.#resources.get(name)
          if (!target) throw new HTTPError(404, 'Unknown endpoint')
          if (id === 'resources.get') json(await target.read(lifetime.signal))
          else if (id === 'resources.send') {
            const value = await body(request) as Json
            if (name === 'account' && isObject(value)
              && ['providers', 'signin', 'signup', 'session', 'refresh', 'resume', 'models'].includes(String(value.action))) operation = String(value.action)
            if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
            json(await target.send(value, lifetime.signal))
          } else if (id === 'resources.events' || id === 'resources.stream' && target.stream) {
            if (request.headers['last-event-id']) throw new HTTPError(400, 'Resource observations have no replay cursor')
            const stream = id === 'resources.stream'
              ? target.stream!(await body(request) as Json, lifetime.signal) : target.subscribe(lifetime.signal)
            // Validate/admit before committing streaming headers; HTTP failures
            // remain distinguishable from a started protocol run.
            const iterator = stream[Symbol.asyncIterator]()
            try {
              const first = id === 'resources.stream' ? await iterator.next() : undefined
              startEvents(response)
              let item = first ?? await iterator.next()
              while (!item.done) {
                await event(response, `data: ${JSON.stringify(item.value)}\n\n`, lifetime.signal)
                if (id === 'resources.events') observation()
                item = await iterator.next()
              }
              response.end()
            } finally { await iterator.return?.() }
          } else throw new HTTPError(404, 'Unknown resource endpoint')
          break
        }
        default: {
          const unhandled: never = id
          throw new Error('Published route has no handler: ' + unhandled)
        }
      }
    } catch (error) {
      if (response.writableEnded) { /* The response was already complete. */ }
      else if (response.headersSent || response.destroyed) response.destroy()
      else {
        response.setHeader('connection', 'close')
        const status = !this.#machine.available ? 503 : error instanceof HTTPError ? error.status : 409
        json({ error: error instanceof HTTPError ? error.message : status === 503 ? 'Machine is unavailable; reopen to recover' : 'Machine rejected the operation' }, status)
      }
      if (!this.#machine.available && !this.#machine.quiescing && !this.#stopping) this.#fail(new Error('Machine stopped after an uncertain operation'))
    } finally {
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
