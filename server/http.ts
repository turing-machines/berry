import { isObject } from '../utils/object.ts'
import { createServer, type IncomingMessage, type ServerResponse, type Server as HTTPServer } from 'node:http'
import { once } from 'node:events'
import { timingSafeEqual } from 'node:crypto'
import type { Machine } from '../machine/machine.ts'
import type { Clock } from '../machine/control/clock.ts'
import type { Limits } from '../machine/control/limits.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import type { Message } from '../machine/ports/port.ts'
import type { Resource } from './resource.ts'

type Configuration = Readonly<{
  entry: Readonly<{ target: string; permissions: readonly string[]; conversation?: true }>
  exports?: readonly Readonly<{ target: string; permissions: readonly string[]; conversation?: true }>[]
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
  token: string
  executionId?: string
  clientOrigin?: string
}>

class HTTPError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function object(value: unknown, keys: readonly string[]): Record<string, Json> {
  if (!isObject(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new HTTPError(400, 'Invalid request fields')
  }
  return value as Record<string, Json>
}

function integer(value: string | null, fallback: number): number {
  if (value === null) return fallback
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new HTTPError(400, 'Invalid cursor or limit')
  return Number(value)
}

async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json'
    || request.headers['content-encoding'] !== undefined) throw new HTTPError(415, 'Expected uncompressed application/json')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += (chunk as Buffer).length
    if (bytes > 8_388_608) throw new HTTPError(413, 'Request body exceeds 8 MiB')
    chunks.push(chunk as Buffer)
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  catch { throw new HTTPError(400, 'Invalid UTF-8 JSON') }
}

export class Server {
  readonly closed: Promise<void>
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #configuration: Configuration
  readonly #http: HTTPServer
  readonly #settle: (error?: unknown) => void
  readonly #resources: ReadonlyMap<string, Resource>
  readonly #reset: (() => void) | undefined
  #resetting = false
  #port: number | undefined
  #running: Promise<void> | undefined
  #closing: Promise<void> | undefined
  #stopping = false
  #fault: unknown

  // Public entries are a view of accepted configuration, not an agent registry.
  #entries() {
    const entries = new Map<string, Configuration['entry'] & Readonly<{ definition: Machine['targets'][number]['definition']; available: boolean; reason?: string }>>()
    for (const entry of [this.#configuration.entry, ...(this.#configuration.exports ?? [])]) {
      const target = this.#machine.targets.find(target => target.id === entry.target)
      if (target) entries.set(target.id, { ...entry, definition: target.definition, available: true })
    }
    for (const { installation, available, reason } of this.#machine.installations) for (const entry of installation.exports) {
      if (!entries.get(entry.target)?.available) entries.set(entry.target, { ...entry,
        definition: installation.bindings.find(target => target.id === entry.target)!.definition, available,
        ...(reason === undefined ? {} : { reason }) })
    }
    return entries
  }

  #conversation(target: string): string | undefined {
    const requestId = `conversation:${address(target).slice(7)}`
    let id = target === this.#configuration.entry.target ? this.#configuration.executionId : undefined
    id ??= this.#machine.executions.find(execution => execution.requestId === requestId)?.id
    for (const execution of this.#machine.executions) if (id && execution.previousExecutionId === id) id = execution.id
    return id
  }

  #agents() {
    return [...this.#entries().values()].map(entry => {
      const executionId = this.#conversation(entry.target)
      return { id: entry.target, name: entry.definition.name, description: entry.definition.description,
        available: entry.available, ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        conversation: entry.conversation === true, ...(executionId ? { executionId } : {}) }
    })
  }

  constructor(machine: Machine, configuration: Configuration, clock: Clock, resources: readonly Resource[] = [], reset?: () => void) {
    this.#reset = reset
    if (resources.some(resource => !/^[a-z][a-z0-9-]{0,63}$/.test(resource.name))
      || new Set(resources.map(resource => resource.name)).size !== resources.length) throw new Error('Invalid host resources')
    this.#resources = new Map(resources.map(resource => [resource.name, resource]))
    if (!/^[\x21-\x7e]{32,256}$/.test(configuration.token)) throw new Error('Server requires a 32–256 character bearer token')
    if (configuration.clientOrigin !== undefined) {
      const origin = new URL(configuration.clientOrigin)
      if (origin.origin !== configuration.clientOrigin || !['http:', 'https:'].includes(origin.protocol)
        || origin.protocol === 'http:' && !['127.0.0.1', 'localhost'].includes(origin.hostname)) {
        throw new Error('Client origin must be HTTPS or loopback HTTP')
      }
    }
    if (configuration.executionId !== undefined && machine.inspect(configuration.executionId).target.id !== configuration.entry.target) {
      throw new Error('Startup execution does not match the configured entry')
    }
    this.#machine = machine
    this.#clock = clock
    this.#configuration = immutable(configuration)
    let settle!: (error?: unknown) => void
    this.closed = new Promise<void>((resolve, reject) => { settle = error => error === undefined ? resolve() : reject(error) })
    this.#settle = settle
    void this.closed.catch(() => {})
    this.#http = createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 }, (request, response) => {
      void this.#handle(request, response)
    })
    this.#http.maxConnections = 32
    this.#http.maxRequestsPerSocket = 100
    this.#http.on('error', error => {
      if (this.#port !== undefined) this.#fail(error)
    })
  }

  async listen(port = 0): Promise<string> {
    if (!Number.isInteger(port) || port < 0 || port > 65535 || this.#port !== undefined || this.#stopping) throw new Error('Invalid server listen')
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => reject(error)
      this.#http.once('error', failed)
      this.#http.listen(port, '127.0.0.1', () => {
        this.#http.removeListener('error', failed)
        resolve()
      })
    })
    this.#port = (this.#http.address() as { port: number }).port
    this.#drive()
    return `http://127.0.0.1:${this.#port}`
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#stopping = true
    this.#closing = (async () => {
      const stopped = new Promise<void>(resolve => this.#http.close(() => resolve()))
      this.#http.closeAllConnections()
      try { await this.#machine.close() }
      catch (error) { this.#fault ??= error }
      await stopped
      await this.#running
      this.#settle(this.#fault)
    })()
    return this.#closing
  }

  #fail(error: unknown): void {
    if (this.#stopping) return
    this.#fault = error
    void this.close()
  }

  #drive(): void {
    if (this.#running || this.#stopping) return
    this.#running = (async () => {
      while (!this.#stopping) {
        const execution = this.#machine.executions.find(execution => execution.parentCallId === null && !execution.outcome)
        if (!execution) return
        await this.#machine.run(execution.id)
      }
    })().catch(error => this.#fail(error)).finally(() => { this.#running = undefined })
  }

  #authenticate(request: IncomingMessage): void {
    const expected = Buffer.from(`Bearer ${this.#configuration.token}`)
    const supplied = Buffer.from(request.headers.authorization ?? '')
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new HTTPError(401, 'Bearer token required')
  }

  #origin(request: IncomingMessage, response: ServerResponse): boolean {
    const origin = request.headers.origin
    if (![`127.0.0.1:${this.#port}`, `localhost:${this.#port}`].includes(request.headers.host ?? '')
      || origin !== undefined && origin !== this.#configuration.clientOrigin) {
      throw new HTTPError(403, 'Host or Origin is not allowed')
    }
    if (origin !== undefined) {
      response.setHeader('access-control-allow-origin', origin)
      response.setHeader('vary', 'Origin')
    }
    if (request.method !== 'OPTIONS') return false
    const headers = (request.headers['access-control-request-headers'] ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)
    if (!origin || !['GET', 'POST'].includes(request.headers['access-control-request-method'] ?? '')
      || headers.some(h => !['authorization', 'content-type', 'last-event-id'].includes(h))) {
      throw new HTTPError(403, 'Preflight is not allowed')
    }
    response.setHeader('access-control-allow-methods', 'GET, POST')
    response.setHeader('access-control-allow-headers', 'Authorization, Content-Type, Last-Event-ID')
    response.writeHead(204).end()
    return true
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const lifetime = new AbortController()
    const closed = () => lifetime.abort()
    response.once('close', closed)
    let timeout: ReturnType<typeof setTimeout> | undefined = setTimeout(() => response.destroy(), 15000)
    response.setHeader('cache-control', 'no-store')
    response.setHeader('x-content-type-options', 'nosniff')
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(value))
    }
    try {
      if (this.#stopping || this.#resetting || !this.#machine.available) throw new HTTPError(503, 'Machine is unavailable')
      if (this.#origin(request, response)) return
      this.#authenticate(request)
      if (!request.url?.startsWith('/') || request.url.startsWith('//') || request.url.length > 4096) throw new HTTPError(400, 'Invalid request URL')
      const url = new URL(request.url, 'http://localhost')
      let path: string[]
      try { path = url.pathname.slice(1).split('/').map(decodeURIComponent) }
      catch { throw new HTTPError(400, 'Invalid encoded path') }
      const [resource, id, action] = path
      if (path.length > 3) throw new HTTPError(404, 'Unknown endpoint')
      const isPortRead = resource === 'ports' && id && request.method === 'GET' && (action === undefined || action === 'events')
      if ([...url.searchParams.keys()].some(key => !isPortRead || !['after', 'limit'].includes(key) || url.searchParams.getAll(key).length !== 1)) {
        throw new HTTPError(400, 'Unexpected query parameters')
      }
      if (resource === 'machine' && path.length === 1 && request.method === 'GET') {
        const executionId = this.#conversation(this.#configuration.entry.target)
        json({ machineId: this.#machine.id, generation: this.#machine.generation, resettable: !!this.#reset,
          revision: this.#machine.revision, resources: [...this.#resources.keys()], entry: this.#configuration.entry.target, agents: this.#agents(),
          ...(executionId === undefined ? {} : { executionId }) })
      } else if (resource === 'calls' && path.length === 1 && request.method === 'GET') {
        json(this.#machine.unresolvedCalls)
      } else if (resource === 'calls' && id && action === 'reconcile' && request.method === 'POST') {
        const data = object(await body(request), ['reason'])
        if (typeof data['reason'] !== 'string') throw new HTTPError(400, 'Reconciliation requires a reason')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        await this.#machine.reconcile(id, data['reason'])
        json({ unresolvedCalls: this.#machine.unresolvedCalls })
        this.#drive()
      } else if (resource === 'agents' && id && action === 'open' && request.method === 'POST') {
        object(await body(request), [])
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const entry = this.#entries().get(id)
        if (!entry?.conversation) throw new HTTPError(403, 'Agent does not expose a conversation')
        if (!entry.available) throw new HTTPError(409, entry.reason ?? 'Agent is unavailable')
        const { timeout, ...limits } = this.#configuration.limits
        const executionId = this.#conversation(id) ?? (await this.#machine.start(id, undefined, entry.permissions,
          { ...limits, deadline: this.#clock.now() + timeout }, `conversation:${address(id).slice(7)}`))
        json({ machineId: this.#machine.id, executionId }, 202)
        this.#drive()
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
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          json(await target.send(value, lifetime.signal))
        }
        else if (action === 'events' && request.method === 'GET') {
          if (request.headers['last-event-id']) throw new HTTPError(400, 'Resource observations have no replay cursor')
          clearTimeout(timeout)
          timeout = undefined
          response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
          for await (const value of target.subscribe(lifetime.signal)) {
            const data = `data: ${JSON.stringify(value)}\n\n`
            if (Buffer.byteLength(data) > 2_097_152) throw new Error('Resource observation exceeds 2 MiB')
            if (!response.write(data)) await once(response, 'drain', { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]) })
          }
          response.end()
        } else throw new HTTPError(404, 'Unknown resource endpoint')
      } else if (resource === 'executions' && path.length === 1 && request.method === 'POST') {
        const value = object(await body(request), ['requestId', 'input'])
        if (typeof value.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.requestId)) throw new HTTPError(400, 'Invalid requestId')
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const { entry, limits: { timeout, ...limits } } = this.#configuration
        const executionId = await this.#machine.start(entry.target, value.input, entry.permissions,
          { ...limits, deadline: this.#clock.now() + timeout }, value.requestId)
        json({ machineId: this.#machine.id, executionId }, 202)
        this.#drive()
      } else if (resource === 'executions' && id && request.method === 'POST' && action === 'resume') {
        object(await body(request), [])
        lifetime.signal.throwIfAborted()
        if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
        const previous = this.#machine.inspect(id)
        const entry = this.#entries().get(previous.target.id)
        if (!entry?.conversation || previous.parentCallId !== null) throw new HTTPError(403, 'Continuation is outside the exposed conversations')
        if (!entry.available) throw new HTTPError(409, entry.reason ?? 'Agent is unavailable')
        const { timeout, ...limits } = this.#configuration.limits
        const executionId = await this.#machine.resume(id, { ...limits, deadline: this.#clock.now() + timeout }, entry.permissions)
        json({ machineId: this.#machine.id, executionId }, 202)
        this.#drive()
      } else if (resource === 'executions' && id && (request.method === 'GET' && action === undefined || request.method === 'POST' && action === 'cancel')) {
        try { this.#machine.inspect(id) } catch { throw new HTTPError(404, 'Execution not found') }
        if (action === 'cancel') {
          object(await body(request), [])
          lifetime.signal.throwIfAborted()
          if (this.#resetting || this.#stopping) throw new HTTPError(503, 'Machine is unavailable')
          await this.#machine.cancel(id)
        }
        json(this.#machine.inspect(id))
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
          }
          response.end()
        }
      } else throw new HTTPError(404, 'Unknown endpoint')
    } catch (error) {
      if (response.headersSent || response.destroyed) response.destroy()
      else {
        response.setHeader('connection', 'close')
        const status = !this.#machine.available ? 503 : error instanceof HTTPError ? error.status : 409
        json({ error: error instanceof HTTPError ? error.message : status === 503 ? 'Machine is unavailable; reopen to recover' : 'Machine rejected the operation' }, status)
      }
      if (!this.#machine.available && !this.#stopping) this.#fail(new Error('Machine stopped after an uncertain operation'))
    } finally {
      clearTimeout(timeout)
      lifetime.abort()
      response.removeListener('close', closed)
    }
  }
}
