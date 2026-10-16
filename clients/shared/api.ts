import {utf8Length} from '../../utils/utf8.ts'
import {Logger, logError, logRoute} from '../../utils/log.ts'
import { createParser, type EventSourceMessage } from 'eventsource-parser'
import {MediaType} from '../../utils/media-type.ts'
import {connection as readConnection, hostedConnection, type Connection} from './connection.ts'
export type {Connection} from './connection.ts'
import type { Json } from '../../machine/memory/value.ts'
import {parse, immutable, readMachineInfo, readInstallations, readInstances, readExecutionStatus, readHistoryPage, readPage, readObservation,
  type Page, type Execution, type ExecutionStatus, type HistoryPage, type Observation, type Instance,
  type MachineInfo, type Preparation, type ConversationUpdate, type BundleInspection, type Target,
  type InstallationSelection, type InstallationReview, type UnresolvedCall} from '../../server/protocol.ts'

export type {Page, Execution, ExecutionStatus, HistoryPage, Observation, Agent, Instance, Home, PendingAgent, PendingInstallation,
  MachineInfo, Preparation, ConversationUpdate} from '../../server/protocol.ts'

const pause = (signal: AbortSignal, milliseconds: number) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const abort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, milliseconds)
  signal.addEventListener('abort', abort, {once: true})
})

async function eventStream(response: Response, message: string) {
  const body = response.body
  try {
    if (!body || new MediaType(response.headers.get('content-type')).essence !== 'text/event-stream') throw new Error(message)
  } catch {
    await body?.cancel().catch(() => {})
    throw new Error(message)
  }
  return body.getReader()
}

export class ApiError extends Error {
  readonly status: number
  readonly retryAfterMs: number | undefined
  constructor(status: number, message: string, retryAfterMs?: number) { super(message); this.status = status; this.retryAfterMs = retryAfterMs }
}

export class TransportError extends Error {
  readonly code: string | undefined
  constructor(method: string, path: string, cause: unknown) {
    // Retain diagnostic identity without echoing URLs, credentials or arbitrary
    // transport bodies into a UI error. The original cause remains inspectable.
    const code = (cause as {cause?: {code?: unknown}} | null)?.cause?.code
    const safe = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined
    super(`Machine ${method} ${path.split('?')[0]} transport failed${safe ? ` (${safe})` : ''}`, {cause})
    this.name = 'TransportError'
    this.code = safe
  }
}

const transportChanged = Symbol('Hosted transport credential changed')
type Snapshot = {value: unknown; bytes: number}
type WatchUse = {queue: Snapshot[]; bytes: number; failure?: {cause: unknown}; wake(): void}
type Watched = {uses: Set<WatchUse>; last?: Snapshot; failed: boolean}

export class Api {
  readonly log: Logger
  readonly url: string
  readonly sameHost: boolean
  #settings: Connection
  #deadline: number
  #renewing: Promise<Connection> | undefined
  readonly #fetch: typeof fetch
  readonly #stream: typeof fetch
  readonly #streams = new Set<AbortController>()
  readonly #watched = new Map<string, Watched>()
  #watchRevision = 0
  #watchStop: AbortController | undefined
  #watchTask: Promise<void> | undefined

  // Event streams are held for as long as their observer lives. A transport
  // that reserves a connection per request, such as a renderer's six per host,
  // carries them through `stream` so held streams never starve ordinary requests.
  constructor(connection: Connection, request: typeof fetch, log = Logger.silent(), stream: typeof fetch = request) {
    this.log = log.scope('client-http')
    const settings = readConnection(connection)
    this.url = settings.url
    this.sameHost = settings.sameHost === true
    this.#settings = settings
    this.#deadline = settings.hosted ? performance.now() + settings.hosted.expiresAt - Date.now() : Infinity
    this.#fetch = request
    this.#stream = stream
  }

  get connection(): Connection {return this.#settings}

  /** Open one live application through its own origin. Account and machine
   * credentials never enter its document, URL or upstream server. */
  async serviceAccess(serviceId: string, incarnation: number, signal: AbortSignal): Promise<{url: string; expiresAt: number}> {
    const hosted = this.#settings.hosted
    if (!hosted) throw new Error('This machine has no hosted application route')
    if (hosted.expiresAt - Date.now() < 90_000) await this.renewHosted(signal)
    const value = await this.#json('/service-access', signal, {serviceId, incarnation}) as Record<string, unknown>
    if (!value || value.machineId !== hosted.machineId || value.serviceId !== serviceId || value.incarnation !== incarnation
      || typeof value.origin !== 'string' || typeof value.clientOrigin !== 'string' || typeof value.token !== 'string' || !value.token.startsWith('bapp.')
      || value.token.length > 3077 || typeof value.expiresAt !== 'number' || value.expiresAt <= Date.now() + 1000
      || value.expiresAt > this.#settings.hosted!.expiresAt || value.expiresAt > Date.now() + 300_000)
      throw new Error('Application access does not match this service')
    const origin = new URL(value.origin)
    if (origin.origin !== value.origin || origin.origin === new URL(this.url).origin || origin.username || origin.password
      || !/^app-[a-f0-9]{48}\./.test(origin.hostname) || origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname.endsWith('.localhost')))
      throw new Error('Applications require their own protected origin')
    const response = await this.#fetch(origin.origin + '/.berry/access', {method: 'POST', credentials: 'include', redirect: 'error',
      headers: {authorization: 'Bearer ' + value.token}, signal})
    if (response.status !== 204) {await response.body?.cancel(); throw new ApiError(response.status, 'Private application access was not confirmed')}
    return {url: origin.origin + '/', expiresAt: value.expiresAt}
  }

  /** The edge obtains the proof key from the admitted original machine. The
   * client carries only a single-use code; the machine exchanges it into Secrets. */
  async authorizeHosted(signal: AbortSignal): Promise<void> {
    const scope = this.#settings.hosted
    if (!scope) throw new Error('Hosted entry requires its original connection')
    const value = await this.#json('/account-signin', signal, {})
    if (!value || typeof value !== 'object' || !('contract' in value) || value.contract !== 'berry-hosted-signin-v1'
      || !('origin' in value) || value.origin !== new URL(this.url).origin
      || !('accountId' in value) || value.accountId !== scope.accountId || !('machineId' in value) || value.machineId !== scope.machineId
      || !('status' in value)) throw new Error('Application sign-in belongs to another connection')
    if (value.status === 'ready') return
    if (value.status !== 'authorized' || !('state' in value) || typeof value.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.state)
      || !('code' in value) || typeof value.code !== 'string' || !/^[A-Za-z0-9]{32}$/.test(value.code)) throw new Error('Application sign-in was not confirmed')
    await this.#json('/resources/account', signal, {action: 'complete-signin', state: value.state, code: value.code})
  }

  /** The hosted machine issues access from its own saved human session. The
   * client keeps only this bounded transport credential, never a refresh key. */
  async renewHosted(signal: AbortSignal): Promise<Connection> {
    if (!this.#settings.hosted) return this.#settings
    if (this.#renewing) return this.#renewing
    const original = this.#settings, scope = original.hosted!
    const pending = (async () => {
      // Initial model discovery can briefly reopen the same hosted runtime.
      // Issuing a transport ticket can recover from an explicit unavailable
      // response. A lost response, login exchange and other POSTs stay single
      // attempt; no accepted application work is replayed by this owner.
      const allowance = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      let result: unknown
      for (let attempt = 0; ; attempt++) {
        try {result = await this.#json('/resources/account', allowance, {action: 'machine-access', id: scope.machineId}); break}
        catch (error) {
          allowance.throwIfAborted()
          if (!(error instanceof ApiError) || error.status !== 503
            || (error.retryAfterMs ?? 0) >= 30_000) throw error
          await pause(allowance, Math.max(Math.min(4000, 1000 * 2 ** attempt), error.retryAfterMs ?? 0))
        }
      }
      signal.throwIfAborted()
      const next = hostedConnection(result, {origin: new URL(original.url).origin, accountId: scope.accountId, machineId: scope.machineId})
      if (next.hosted!.expiresAt <= Date.now() + 60_000 || next.hosted!.expiresAt > Date.now() + 300_000) throw new Error('Hosted sign-in is ending; reopen this machine from your account')
      this.#settings = next
      for (const stream of this.#streams) stream.abort(transportChanged)
      this.#deadline = performance.now() + next.hosted!.expiresAt - Date.now()
      return next
    })()
    this.#renewing = pending
    try {return await pending} finally {if (this.#renewing === pending) this.#renewing = undefined}
  }

  async #request(path: string, signal: AbortSignal, body?: Json, bundle?: Uint8Array, headers: Readonly<Record<string, string>> = {}, keepalive = false): Promise<Response> {
    const text = bundle === undefined ? body === undefined ? undefined : JSON.stringify(body) : new TextDecoder('utf-8', {fatal: true}).decode(bundle)
    if (bundle === undefined && text && utf8Length(text) > 8_388_608) throw new Error('Message exceeds the machine request limit')
    return this.#response(path, signal, {method: text === undefined ? 'GET' : 'POST',
      headers: {...headers, ...(text === undefined ? {} : {'content-type': 'application/json'})},
      ...(text === undefined ? {} : {body: text}), ...(keepalive ? {keepalive: true} : {})})
  }

  async #response(path: string, signal: AbortSignal, input: {method: string; headers: Readonly<Record<string, string>>; body?: BodyInit; keepalive?: boolean}, transport = this.#fetch): Promise<Response> {
    signal.throwIfAborted()
    if (this.#settings.hosted && (performance.now() >= this.#deadline || Date.now() >= this.#settings.hosted.expiresAt)) {
      throw new ApiError(401, 'Hosted access expired. Reopen this machine from your account; inspect pending work before submitting it again.')
    }
    const method = input.method
    const started = this.log.time(), route = logRoute(path)
    let response: Response
    try { response = await transport(this.url + path, {
      ...input, signal, credentials: 'omit', redirect: 'error',
      headers: { ...input.headers, authorization: `Bearer ${this.#settings.token}` },
    }) } catch (error) {
      this.log.emit(signal.aborted ? 'debug' : 'warn', 'request.headers', {...logError(error), method, route,
        durationMs: this.log.elapsed(started), outcome: signal.aborted ? 'cancelled' : 'failed'})
      signal.throwIfAborted()
      throw new TransportError(method, path, error)
    }
    this.log.emit(response.ok ? 'debug' : 'warn', 'request.headers', {method, route, statusCode: response.status,
      durationMs: this.log.elapsed(started), outcome: response.ok ? 'completed' : response.status >= 500 ? 'failed' : 'refused',
      requestId: /^[a-f0-9-]{36}$/.test(response.headers.get('x-berry-request-id') ?? '') ? response.headers.get('x-berry-request-id')! : undefined})
    if (!response.ok) {
      let message = `Machine request failed (${response.status})`
      try { const value = await response.json(); if (typeof value.error === 'string') message = value.error } catch { /* Keep the HTTP status when a host returns no JSON. */ }
      const retryAfter = response.headers.get('retry-after')
      const until = retryAfter === null ? NaN : /^\d+$/.test(retryAfter) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter)
      throw new ApiError(response.status, message, Number.isFinite(until) ? Math.max(0, until - Date.now()) : undefined)
    }
    return response
  }

  // A caller that stops waiting abandons the answer, not the exchange: the
  // machine completes every request it accepted, so cancelling the fetch would
  // only turn a completed exchange into a failed one. Its allowance bounds it.
  async #json(path: string, signal: AbortSignal, body?: Json, keepalive = false): Promise<unknown> {
    signal.throwIfAborted()
    let abandon!: () => void
    const abandoned = new Promise<never>((_, reject) => {abandon = () => reject(signal.reason); signal.addEventListener('abort', abandon, {once: true})})
    try {return await Promise.race([this.#exchange(path, signal, body, keepalive), abandoned])}
    finally {signal.removeEventListener('abort', abandon)}
  }

  async #exchange(path: string, signal: AbortSignal, body: Json | undefined, keepalive: boolean): Promise<unknown> {
    // One read allowance spans attempts and body consumption. Writes retain
    // their explicit receipt/retry owners; this loop must never replay effects.
    const allowance = AbortSignal.timeout(30_000)
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted(); allowance.throwIfAborted()
      try {
        const response = await this.#request(path, allowance, body, undefined, {}, keepalive)
        let text: string
        try { text = await response.text() }
        catch (error) { allowance.throwIfAborted(); throw new TransportError(body === undefined ? 'GET' : 'POST', path, error) }
        return parse(text)
      } catch (error) {
        allowance.throwIfAborted()
        if (body !== undefined || attempt >= 2 || !(error instanceof TransportError
          || error instanceof ApiError && [429, 502, 503, 504].includes(error.status))) throw error
        // Account capacity can refuse a burst of independent shell reads. Keep
        // writes single-attempt and let a long server delay return to the user.
        if (error instanceof ApiError && (error.retryAfterMs ?? 0) >= 30_000) throw error
        const backoff = error instanceof ApiError && error.status === 429 ? 1000 * (attempt + 1) + Math.random() * 500 : 200 * (attempt + 1)
        const delayMs = Math.max(backoff, error instanceof ApiError ? error.retryAfterMs ?? 0 : 0)
        this.log.emit('warn', 'request.retry', {...logError(error), route: logRoute(path), attempt: attempt + 1, delayMs})
        await pause(AbortSignal.any([signal, allowance]), delayMs)
      }
    }
  }

  async admit(bundle: Uint8Array, signal: AbortSignal): Promise<string> {
    const value = await (await this.#request('/bundles', AbortSignal.any([signal, AbortSignal.timeout(30_000)]), undefined, bundle)).json()
    if (typeof value.root !== 'string') throw new Error('Invalid content receipt')
    return value.root
  }
  async prepare(root: string, permissions: readonly string[], signal: AbortSignal, connections?: Readonly<Record<string, string>>): Promise<Preparation> {
    return await this.#json('/preparations', signal, {root, permissions, ...(connections === undefined ? {} : {connections})}) as Preparation
  }
  async inspectBundle(root: string, signal: AbortSignal, connections?: Readonly<Record<string, string>>): Promise<BundleInspection> {
    return await this.#json(`/bundles/${encodeURIComponent(root)}/inspection`, signal, connections === undefined ? undefined : {connections}) as BundleInspection
  }
  async preparations(signal: AbortSignal): Promise<readonly Preparation[]> {
    return (await this.#json('/preparations', signal) as {items: Preparation[]}).items
  }
  async targets(signal: AbortSignal): Promise<readonly Target[]> {
    return (await this.#json('/targets', signal) as {items: readonly Target[]}).items
  }
  async installations(signal: AbortSignal): Promise<readonly InstallationSelection[]> {
    return readInstallations(await this.#json('/installations', signal))
  }
  async invoke(root: string, entry: string, requestId: string, signal: AbortSignal, input?: Json): Promise<string> {
    const value = await this.#json('/executions', signal, {root, entry, requestId, ...(input === undefined ? {} : {input})}) as {executionId?: unknown}
    if (typeof value.executionId !== 'string') throw new Error('Invalid invocation receipt')
    return value.executionId
  }
  async value(address: string, signal: AbortSignal): Promise<Json> {
    return await this.#json(`/values/${encodeURIComponent(address)}`, signal) as Json
  }
  async unresolved(signal: AbortSignal): Promise<readonly UnresolvedCall[]> {
    return await this.#json('/calls', signal) as readonly UnresolvedCall[]
  }
  async reconcile(id: string, reason: string, signal: AbortSignal): Promise<void> {
    await this.#json(`/calls/${encodeURIComponent(id)}/reconcile`, signal, {reason})
  }
  async start(requestId: string, signal: AbortSignal, input?: Json): Promise<string> {
    const value = await this.#json('/executions', signal, {requestId, ...(input === undefined ? {} : {input})}) as {executionId: string}
    if (typeof value.executionId !== 'string') throw new Error('Invalid invocation receipt')
    return value.executionId
  }
  async *export(root: string | undefined, signal: AbortSignal, allowance?: {bytes: number; values: number}): AsyncGenerator<Uint8Array> {
    const query = allowance ? `?bytes=${allowance.bytes}&values=${allowance.values}` : ''
    const response = await this.#request(`/bundles${root === undefined ? '' : `/${encodeURIComponent(root)}`}${query}`, signal)
    yield* this.#bytes(response)
  }

  async *file(root: string, signal: AbortSignal, range?: Readonly<{offset: number; length: number}>): AsyncGenerator<Uint8Array> {
    if (!/^sha256:[a-f0-9]{64}$/.test(root)) throw new Error('Invalid retained file reference')
    if (range && (!Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.length) || range.offset < 0 || range.length < 1
      || !Number.isSafeInteger(range.offset + range.length))) throw new Error('Invalid retained file range')
    const response = await this.#request(`/files/${encodeURIComponent(root)}`, signal, undefined, undefined,
      range ? {range: `bytes=${range.offset}-${range.offset + range.length - 1}`} : {})
    if (response.headers.get('etag') !== `"${root}"` || response.status !== (range ? 206 : 200)
      || range && !response.headers.get('content-range')?.startsWith(`bytes ${range.offset}-${range.offset + range.length - 1}/`)) {
      await response.body?.cancel()
      throw new Error('Retained file response does not match the requested identity and range')
    }
    const size = response.headers.get('content-length')
    if (size === null || !/^\d+$/.test(size) || !Number.isSafeInteger(Number(size)) || range && Number(size) !== range.length) {
      await response.body?.cancel()
      throw new Error('Invalid retained file response length')
    }
    let received = 0
    for await (const bytes of this.#bytes(response)) {
      received += bytes.length
      if (received > Number(size)) throw new Error('Retained file response exceeded its length')
      yield bytes
    }
    if (received !== Number(size)) throw new Error('Retained file response ended before its declared length')
  }

  async retainFile(file: Blob, filename: string, signal: AbortSignal): Promise<Readonly<{file: {$ref: string}; bytes: number; sha256: string; mediaType: string; filename: string}>> {
    const mediaType = file.type || 'application/octet-stream'
    const response = await this.#response('/files', signal, {method: 'POST', body: file,
      headers: {'content-type': mediaType, 'x-berry-filename': encodeURIComponent(filename)}})
    const value = await response.json()
    if (!value || typeof value !== 'object' || !value.file || typeof value.file.$ref !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.file.$ref)
      || value.bytes !== file.size || value.filename !== filename || value.mediaType !== mediaType
      || typeof value.sha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.sha256)) throw new Error('Invalid retained file upload receipt')
    return value
  }

  async *#bytes(response: Response): AsyncGenerator<Uint8Array> {
    if (!response.body) throw new Error('Response stream is unavailable')
    const reader = response.body.getReader()
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) return
        yield chunk.value
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  }

  async *#events(path: () => string, signal: AbortSignal, unavailable: string, maximum = 2_097_152): AsyncGenerator<EventSourceMessage> {
    for (;;) {
      signal.throwIfAborted()
      const selected = path(), started = this.log.time(), route = logRoute(selected)
      const connection = new AbortController(), lifetime = AbortSignal.any([signal, connection.signal]), released = new AbortController()
      this.#streams.add(connection)
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, bytes = 0, rotated = false, outcome = 'disconnected'
      try {
        // A stream's request is never cancelled before it answers: a reader
        // that stops first closes the stream once the answer arrives. Cancelled
        // in flight, every change of observed topics was a failed request.
        const opening = new AbortController(), bound = setTimeout(() => opening.abort(new Error(unavailable)), 30_000)
        try {reader = await eventStream(await this.#response(selected, opening.signal, {method: 'GET', headers: {}}, this.#stream), unavailable)}
        finally {clearTimeout(bound)}
        // A transport may not end its body on abort; cancelling the reader
        // releases a pending read and the connection either way.
        const held = reader
        lifetime.addEventListener('abort', () => void held.cancel(lifetime.reason).catch(() => {}), {once: true, signal: released.signal})
        if (lifetime.aborted) {void held.cancel(lifetime.reason).catch(() => {}); lifetime.throwIfAborted()}
        const decoder = new TextDecoder('utf-8', {fatal: true}), events: EventSourceMessage[] = []
        const parser = createParser({maxBufferSize: maximum, onError: error => {throw error}, onEvent: event => {
          if (utf8Length(event.data) > maximum) throw new Error('Stream event exceeds client limit')
          events.push(event)
        }})
        this.log.emit('info', 'stream.opened', {route})
        for (;;) {
          let chunk: ReadableStreamReadResult<Uint8Array>
          try {chunk = await reader.read()}
          catch (error) {lifetime.throwIfAborted(); throw new TransportError('GET', selected, error)}
          lifetime.throwIfAborted()
          if (chunk.done) {outcome = 'completed'; return}
          bytes += chunk.value.byteLength
          parser.feed(decoder.decode(chunk.value, {stream: true}))
          for (const event of events) {signal.throwIfAborted(); yield event}
          events.length = 0
        }
      } catch (error) {
        if (!signal.aborted && connection.signal.reason === transportChanged) {rotated = true; outcome = 'rotated'}
        else {
          outcome = signal.aborted ? 'cancelled' : 'failed'
          this.log.emit(signal.aborted ? 'debug' : 'warn', 'stream.failed', {...logError(error), route, outcome})
          throw error
        }
      } finally {
        this.#streams.delete(connection); released.abort()
        await reader?.cancel().catch(() => {}); reader?.releaseLock()
        this.log.emit(outcome === 'failed' ? 'warn' : 'info', 'stream.closed', {route,
          durationMs: this.log.elapsed(started), bytes, outcome: signal.aborted ? 'cancelled' : outcome})
      }
      // Credential replacement reopens only GET observations. Complete events
      // have already been yielded; an unfinished frame belongs to the old read.
      if (!rotated) return
    }
  }

  async *observeInfo(signal: AbortSignal): AsyncGenerator<MachineInfo> {
    for await (const value of this.#watch('machine', signal)) yield readMachineInfo(value)
  }

  async info(signal: AbortSignal): Promise<MachineInfo> {
    return readMachineInfo(await this.#json('/machine', signal))
  }
  async openAgent(id: string, signal: AbortSignal, input?: Json): Promise<string> {
    const value = await this.#json(`/agents/${encodeURIComponent(id)}/open`, signal, input === undefined ? {} : {input}) as { executionId?: unknown }
    if (typeof value.executionId !== 'string') throw new Error('Invalid conversation receipt')
    return value.executionId
  }
  async instances(signal: AbortSignal): Promise<readonly Instance[]> {
    const items: Instance[] = []
    let after = 0
    for (;;) {
      const page = readInstances(await this.#json(`/instances?after=${after}&limit=128`, signal))
      if (page.cursor < after || page.more && page.cursor <= after) throw new Error('Invalid instance listing')
      items.push(...page.items)
      if (!page.more) return immutable(items)
      after = page.cursor
    }
  }
  async startAgent(id: string, requestId: string, signal: AbortSignal, input?: Json): Promise<string> {
    const value = await this.#json(`/agents/${encodeURIComponent(id)}/start`, signal, { requestId, ...(input === undefined ? {} : {input}) }) as { instanceId?: unknown }
    if (typeof value.instanceId !== 'string') throw new Error('Invalid instance receipt')
    return value.instanceId
  }
  async selectInstallation(id: string, version: number, root: string | null, signal: AbortSignal): Promise<InstallationSelection> {
    const review = await this.reviewInstallation(id, version, root, signal)
    return await this.applyInstallation(id, version, root, review.review, signal)
  }
  async reviewInstallation(id: string, version: number, root: string | null, signal: AbortSignal, permissions?: readonly string[], connections?: Readonly<Record<string, string>>): Promise<InstallationReview> {
    return await this.#json(`/installations/${encodeURIComponent(id)}`, signal, {version, root, dryRun: true,
      ...(permissions === undefined ? {} : {permissions}), ...(connections ? {connections} : {})}) as InstallationReview
  }
  async applyInstallation(id: string, version: number, root: string | null, review: string, signal: AbortSignal, permissions?: readonly string[], connections?: Readonly<Record<string, string>>): Promise<InstallationSelection> {
    return await this.#json(`/installations/${encodeURIComponent(id)}`, signal, {version, root, review,
      ...(permissions === undefined ? {} : {permissions}), ...(connections ? {connections} : {})}) as InstallationSelection
  }
  async reset(generation: number, signal: AbortSignal): Promise<void> {
    await this.#json('/reset', signal, { generation })
  }
  async resource(name: string, signal: AbortSignal, command?: Json, options: {keepalive?: boolean} = {}): Promise<unknown> {
    return this.#json(`/resources/${encodeURIComponent(name)}`, signal, command, options.keepalive)
  }
  async *observe(name: string, signal: AbortSignal, transient = false): AsyncGenerator<unknown> {
    try {
      if (!transient) {
        if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error('Invalid observation resource')
        yield* this.#watch('resources/' + name, signal)
        return
      }
      for await (const event of this.#events(() => `/resources/${encodeURIComponent(name)}/events`, signal, 'Resource stream is unavailable'))
        yield parse(event.data)
    } catch (error) {
      if (!signal.aborted) this.log.emit('warn', 'observation.failed', {...logError(error), route: 'resources', outcome: 'failed'})
      throw error
    }
  }

  // Read projections share one connection per Api authority. Exact transient
  // streams and durable Port cursors keep their existing independent owners.
  async *#watch(topic: string, signal: AbortSignal): AsyncGenerator<unknown> {
    signal.throwIfAborted()
    let row = this.#watched.get(topic)
    const created = !row || row.failed
    if (created) {
      if (!row && this.#watched.size >= 64) throw new Error('Observation topic limit exceeded')
      row = {uses: new Set(), failed: false}; this.#watched.set(topic, row)
    }
    const held = row!, changed = {value: Promise.withResolvers<void>()}
    const use: WatchUse = {queue: held.last ? [held.last] : [], bytes: held.last?.bytes ?? 0,
      wake: () => {const previous = changed.value; changed.value = Promise.withResolvers<void>(); previous.resolve()}}
    held.uses.add(use); signal.addEventListener('abort', use.wake)
    if (created) this.#changeWatch()
    try {
      for (;;) {
        signal.throwIfAborted()
        if (use.failure) throw use.failure.cause
        const value = use.queue.shift()
        if (value) {use.bytes -= value.bytes; yield value.value}
        else await changed.value.promise
      }
    } finally {
      signal.removeEventListener('abort', use.wake); held.uses.delete(use)
      if (!held.uses.size && this.#watched.get(topic) === held) {this.#watched.delete(topic); this.#changeWatch()}
    }
  }

  #changeWatch(): void {
    this.#watchRevision++; this.#watchStop?.abort()
    if (this.#watchTask || !this.#watched.size) return
    const task = Promise.resolve().then(() => this.#runWatch()).finally(() => {
      if (this.#watchTask !== task) return
      this.#watchTask = undefined
      if ([...this.#watched.values()].some(row => !row.failed)) this.#changeWatch()
    })
    this.#watchTask = task
    void task.catch(() => {})
  }

  async #runWatch(): Promise<void> {
    while (this.#watched.size) {
      const selected = new Map([...this.#watched].filter(([, row]) => !row.failed))
      if (!selected.size) return
      const revision = this.#watchRevision, stop = new AbortController()
      this.#watchStop = stop
      try {
        const query = new URLSearchParams({topics: [...selected.keys()].sort().join(',')})
        for await (const event of this.#events(() => '/observations?' + query, stop.signal, 'Machine observation is unavailable')) {
          const failed = event.event?.startsWith('unavailable/') === true
          const topic = failed ? event.event!.slice(12) : event.event
          const row = topic === undefined ? undefined : selected.get(topic)
          if (!row) throw new Error('Observation belongs to another topic')
          if (failed) {
            row.failed = true
            for (const use of row.uses) {use.failure = {cause: new Error('Observation resource is unavailable')}; use.wake()}
            continue
          }
          const snapshot = {value: parse(event.data), bytes: utf8Length(event.data)}
          row.last = snapshot
          for (const use of row.uses) {
            if (use.failure) continue
            if (use.bytes + snapshot.bytes > 2_097_152) {
              use.failure = {cause: new Error('Observation reader exceeded its pending byte allowance')}
              use.queue.length = 0; use.bytes = 0
            }
            else {use.queue.push(snapshot); use.bytes += snapshot.bytes}
            use.wake()
          }
        }
        if (revision === this.#watchRevision) throw new Error('Machine observation ended')
      } catch (cause) {
        if (!stop.signal.aborted) {
          for (const row of selected.values()) {
            row.failed = true
            for (const use of row.uses) {use.failure = {cause}; use.wake()}
          }
          return
        }
      } finally {if (this.#watchStop === stop) this.#watchStop = undefined}
    }
  }

  async resume(id: string, signal: AbortSignal): Promise<string> {
    const value = await this.#json(`/executions/${encodeURIComponent(id)}/resume`, signal, {}) as { executionId?: unknown }
    if (typeof value.executionId !== 'string') throw new Error('Invalid continuation receipt')
    return value.executionId
  }
  async reviewConversationUpdate(instanceId: string, executionId: string, preparation: string, signal: AbortSignal,
    replacement: Readonly<{resetState?: true; input?: Json}> = {}): Promise<ConversationUpdate> {
    return await this.#json(`/instances/${encodeURIComponent(instanceId)}/update`, signal,
      {executionId, preparation, ...replacement, dryRun: true}) as ConversationUpdate
  }
  async applyConversationUpdate(proposal: ConversationUpdate, signal: AbortSignal): Promise<string> {
    const value = await this.#json(`/instances/${encodeURIComponent(proposal.instanceId)}/update`, signal,
      {executionId: proposal.executionId, preparation: proposal.preparation, review: proposal.review,
        ...(proposal.resetState ? {resetState: true} : {}), ...(proposal.input === undefined ? {} : {input: proposal.input})}) as {executionId: string}
    return value.executionId
  }
  async read(id: string, after: number, signal: AbortSignal): Promise<Page> {
    return readPage(await this.#json(`/ports/${encodeURIComponent(id)}?after=${after}&limit=128`, signal))
  }
  async inspect(id: string, signal: AbortSignal): Promise<Execution> {
    return await this.#json(`/executions/${encodeURIComponent(id)}`, signal) as Execution
  }
  async status(id: string, signal: AbortSignal): Promise<ExecutionStatus> {
    const status = readExecutionStatus(await this.#json(`/executions/${encodeURIComponent(id)}/status`, signal))
    if (status.id !== id) throw new Error('Execution observation belongs to another target')
    return status
  }
  async workspace(id: string, signal: AbortSignal): Promise<Instance> {
    const value=await this.#json(`/executions/${encodeURIComponent(id)}/workspace`,signal)
    return readInstances({items:[value],cursor:1,more:false}).items[0]!
  }
  async history(id: string, signal: AbortSignal, options: {before?: number; after?: number; around?: number; pending?: string} = {}): Promise<HistoryPage> {
    const query = new URLSearchParams(Object.entries(options).map(([key, value]) => [key, String(value)]))
    const page = readHistoryPage(await this.#json(`/executions/${encodeURIComponent(id)}/history?${query}`, signal))
    if (page.execution.instanceId !== id) throw new Error('Conversation history belongs to another instance')
    return page
  }
  async calls(id: string, signal: AbortSignal, scope: 'executions' | 'instances' = 'executions'): Promise<Observation> {
    const calls: Observation['calls'][number][] = []
    let after = 0
    for (;;) {
      const page = readObservation(await this.#json(`/${scope}/${encodeURIComponent(id)}/calls?after=${after}&limit=128`, signal))
      if (page.executionId !== id || !Array.isArray(page.calls) || !Number.isSafeInteger(page.cursor)
        || page.cursor < after || typeof page.more !== 'boolean' || page.more && page.cursor <= after) throw new Error('Invalid call listing')
      calls.push(...page.calls)
      if (!page.more) return immutable({...page, calls})
      after = page.cursor
    }
  }
  async callDetails(id: string, offset: number, callId: string, signal: AbortSignal, scope: 'executions' | 'instances' = 'executions'): Promise<Observation['calls'][number]> {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid call position')
    const page = readObservation(await this.#json(`/${scope}/${encodeURIComponent(id)}/calls?after=${offset}&limit=1&details=true`, signal))
    const call = page.calls[0]
    if (page.executionId !== id || page.calls.length !== 1 || call?.id !== callId) throw new Error('Activity changed. Reopen the call details.')
    return call
  }
  async cancel(id: string, signal: AbortSignal): Promise<Execution> {
    return await this.#json(`/executions/${encodeURIComponent(id)}/cancel`, signal, {}) as Execution
  }
  async interrupt(id: string, signal: AbortSignal): Promise<Execution> {
    return await this.#json(`/executions/${encodeURIComponent(id)}/interrupt`, signal, {}) as Execution
  }
  async send(id: string, message: { id: string; content: Json }, signal: AbortSignal): Promise<void> {
    const value = await this.#json(`/ports/${encodeURIComponent(id)}/messages`, signal, { messages: [message] }) as { sequences?: unknown }
    if (!Array.isArray(value.sequences) || value.sequences.length !== 1 || !Number.isSafeInteger(value.sequences[0])) throw new Error('Invalid message receipt')
  }
  async sendInput(id: string, message: {id: string; content: Json}, signal: AbortSignal): Promise<{executionId: string; sequence: number}> {
    const value = await this.#json(`/executions/${encodeURIComponent(id)}/messages`, signal, {messages: [message]}) as {executionId?: unknown; sequence?: unknown}
    if (typeof value.executionId !== 'string' || !value.executionId || !Number.isSafeInteger(value.sequence) || Number(value.sequence) < 1)
      throw new Error('Invalid execution input receipt')
    return {executionId: value.executionId, sequence: Number(value.sequence)}
  }

  async *subscribe(id: string, after: number, signal: AbortSignal): AsyncGenerator<Page> {
    let cursor = after
    try {
      for await (const event of this.#events(() => `/ports/${encodeURIComponent(id)}/events?after=${cursor}&limit=64`, signal,
        'Machine did not open an event stream', 20_971_520)) {
        const page = readPage(parse(event.data))
        if (!Array.isArray(page.records) || page.records.length > 128 || !Number.isSafeInteger(page.cursor)
          || page.cursor < cursor || typeof page.more !== 'boolean' || !Object.hasOwn(page, 'outcome')
          || event.id !== String(page.cursor)) throw new Error('Invalid stream page')
        let next = cursor
        for (const record of page.records) {
          if (record.sequence !== ++next || typeof record.id !== 'string' || !['input', 'output'].includes(record.direction)
            || !['message', 'progress'].includes(record.kind) || !Object.hasOwn(record, 'content')) throw new Error('Invalid stream record')
        }
        if (page.cursor !== next || page.more && next === cursor) throw new Error('Stream cursor skipped records')
        cursor = next
        yield page
        if (page.outcome && !page.more) return
      }
    } catch (error) {
      if (!signal.aborted) this.log.emit('warn', 'observation.failed', {...logError(error), route: 'ports', outcome: 'failed'})
      throw error
    }
  }
}
