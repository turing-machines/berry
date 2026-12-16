import {addAbortSignal, type Duplex} from 'node:stream'
import {finished} from 'node:stream/promises'
import type {OpenApplication} from './application.ts'
import {ProcessView} from './process-view.ts'
import {PackageView} from './package-view.ts'
import {AppVersion} from '../app-version.ts'
import {SessionRefused} from '../../runtime/control/session-refused.ts'
import type {Client} from '../../runtime/control/client.ts'
import {historyValues, primaryPort} from '../../runtime/control/history-entry.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {PackageDirectory} from '../../adapters/files/archive.ts'
import {View} from '../../server/view.ts'
import {HTTPError} from '../../server/request.ts'
import {bearer} from '../../server/admission.ts'
import {isObject} from '../../utils/object.ts'
import {logError, type Logger} from '../../utils/log.ts'
import {interrupted} from '../../utils/promise.ts'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {readPublication, type Publication} from './publication.ts'

type PackageInterface = {format: 'package'; root: string; content: NonNullable<Publication['resource']> | AppVersion; bytes: number}
type DocumentView = Publication & {retained?: true}
type Lease = {session: string; source: Publication['source'] | undefined; signal: AbortSignal; view?: View | ProcessView | PackageView; url: Promise<string>; privateURL?: Promise<string>
  authorize(signal: AbortSignal): Promise<void>; close(drain?: AbortSignal): Promise<void>; waiters: number | undefined}
type Published = (session: string, surface: string | undefined, signal: AbortSignal) => Promise<DocumentView | PackageInterface>
type Assets = (session: string, resource: NonNullable<Publication['resource']>, signal: AbortSignal) => Promise<PackageDirectory>

// A browser borrows only the two root ports of the session that published the
// document. The session owns the origin across idle periods and durable waits.
export class SessionViews {
  static published(values: readonly Value[], surface?: string) {
    if (values.length > 1) throw new HTTPError(409, 'Select a publication surface')
    const value = values[0], publication = isObject(value) && readPublication(value.publication)
    if (!publication || surface !== undefined && publication.source.surface !== surface)
      throw new HTTPError(404, surface !== undefined ? 'This session has no publication surface "' + surface + '".'
        : 'This session has no web interface to open.', 'SESSION_VIEW_UNAVAILABLE')
    return publication
  }

  readonly #leases = new Map<string, Lease>()
  readonly #application: OpenApplication | undefined
  readonly #published: Published
  readonly #directory: Assets
  readonly #connect: (session: string, signal: AbortSignal) => Promise<Client>
  readonly #capacity: number
  readonly #log: Logger | undefined
  readonly #lifetime = new AbortController()
  #origin?: (selection: string) => string

  // The public ingress supplies its address policy. The existing lease owns
  // both routing and revocation when the publication is replaced or its session ends.
  mount(origin: (selection: string) => string) {
    if (this.#origin || this.#leases.size) throw new Error('Session view ingress is already active')
    this.#origin = origin
  }

  constructor(published: Published, directory: Assets, connect: (session: string, signal: AbortSignal) => Promise<Client>, capacity: number, log?: Logger, application?: OpenApplication) {
    this.#application = application
    this.#published = published
    this.#directory = directory
    this.#connect = connect
    this.#capacity = capacity
    this.#log = log
  }

  async #browser(session: string, surface: string | undefined, signal: AbortSignal) {
    const publication = await this.#published(session, surface, signal)
    if (publication.format !== 'package' && (publication.format === 'a2ui' || publication.actions.length || publication.draft))
      throw new HTTPError(422, 'This browser view requires an HTML document or an application', 'SESSION_VIEW_UNAVAILABLE')
    if (publication.format === 'application' && !this.#application) throw new HTTPError(422, 'Computer applications are unavailable')
    return publication
  }

  #key(session: string, publication: DocumentView | PackageInterface) {
    if (publication.format === 'package') return JSON.stringify([session, null, publication.root])
    const coordinates = [session, publication.source.surface, publication.source.revision]
    if (publication.retained) coordinates.push('retained')
    return JSON.stringify(coordinates)
  }

  async browserURL(session: string, signal: AbortSignal) {
    if (!this.#origin) return
    try {return await this.open(session, undefined, signal, 'publication')}
    catch (error) {
      if (error instanceof HTTPError && error.reason === 'SESSION_VIEW_UNAVAILABLE'
        || error instanceof SessionRefused && error.reason === 'SESSION_FINISHED') return
      this.#log?.emit('warn', 'package.ui.unavailable', {rootId: session, ...logError(error)})
    }
  }

  async open(session: string, surface: string | undefined, signal: AbortSignal, publication?: 'publication') {
    if (publication && !this.#origin) throw new HTTPError(404, 'No browser origin is mounted', 'SESSION_VIEW_UNAVAILABLE')
    const lease = await this.#lease(session, surface, signal)
    // The execution wire borrows a private /views/<id>/ mount for its proxy.
    // The operator publishes the same view on its isolated browser origin.
    if (this.#origin && !publication) return lease.privateURL ??= lease.view!.listen()
    return lease.url
  }

  async #lease(session: string, surface: string | undefined, signal: AbortSignal) {
    const stop = AbortSignal.any([this.#lifetime.signal, signal])
    stop.throwIfAborted()
    const publication = await this.#browser(session, surface, stop)
    const source = publication.format === 'package' ? undefined : publication.source
    const selection = this.#key(session, publication)
    const origin = this.#origin?.(selection)
    const key = origin ?? selection
    stop.throwIfAborted()
    const existing = this.#leases.get(key)
    if (existing) return this.#ready(existing, stop)
    if (this.#leases.size >= this.#capacity) throw new HTTPError(429, 'Web view capacity reached')
    let expiry: NodeJS.Timeout | undefined
    const authorize = async (signal: AbortSignal) => {
      const current = await this.#published(session, source?.surface, signal)
      if (this.#key(session, current) !== selection || current.format === 'package' && publication.format === 'package'
        && publication.content instanceof AppVersion && current.content !== publication.content) throw new HTTPError(410, 'Session interface was replaced')
      expiry?.refresh()
    }
    // Reserve capacity before reading the captured package. Peers borrow this
    // revision's preparation, so one request leaving cannot cancel another.
    const lifetime = new AbortController()
    let streams: Set<ServerResponse> | undefined
    const observe = (response: ServerResponse) => {
      if (response.destroyed) return
      if (!streams) streams = new Set()
      streams.add(response)
      response.once('close', () => streams?.delete(response))
    }
    const ready = Promise.resolve().then(() => this.#view(session, publication, authorize, lifetime.signal, observe))
    const close = async (drain?: AbortSignal) => {
      // A reader can open the saved result while its execution is still draining.
      if (drain && expiry) return
      // An admitted output stream flushes the accepted outcome within the
      // session's cleanup deadline. Replacement and host shutdown cancel it.
      if (drain && streams?.size) {
        const signal = AbortSignal.any([drain, lifetime.signal])
        await Promise.allSettled(Array.from(streams, response => finished(response, {cleanup: true, signal})))
      }
      lifetime.abort()
      return lease.view ? lease.view.close() : ready.then(view => view.close(), () => {})
    }
    // A saved document has no running owner to close its listener.
    if (publication.format === 'html' && publication.retained) expiry = setTimeout(() => {
      void close().catch(error => this.#log?.emit('error', 'view.release.failed', {rootId: session, ...logError(error)}))
    }, 30 * 60_000).unref()
    const lease: Lease = {session, source, authorize, close, signal: lifetime.signal, waiters: 0,
      url: ready.then(view => {
        lease.view = view
        lifetime.signal.throwIfAborted()
        return origin ? origin + '/' : view.listen()
      })}
    this.#leases.set(key, lease)
    this.#log?.emit('trace', 'view.reserved', {rootId: session, mode: publication.format, count: this.#leases.size})
    void ready.then(view => view.closed, () => {}).then(() => {
      clearTimeout(expiry)
      lifetime.abort()
      this.#leases.delete(key)
      this.#log?.emit('debug', 'view.released', {rootId: session, mode: publication.format, count: this.#leases.size})
    }, error => {
      this.#log?.emit('error', 'view.release.failed', {rootId: session, outcome: 'unknown', ...logError(error)})
    })
    return this.#ready(lease, stop)
  }

  async #view(session: string, publication: Exclude<DocumentView, {format: 'a2ui'}> | PackageInterface,
    authorize: Lease['authorize'], signal: AbortSignal, observe: (response: ServerResponse) => void) {
    signal.throwIfAborted()
    if (publication.format === 'package') {
      const content = publication.content instanceof AppVersion ? publication.content : await this.#directory(session, publication.content, signal)
      return new PackageView(content, {session, authorize, observe, bytes: publication.bytes, connect: signal => this.#connect(session, signal)}, this.#log)
    }
    if (publication.format === 'application') {
      return new ProcessView(() => this.#application!(publication.process, session), publication.instance, authorize, this.#log)
    }
    const directory = publication.resource && await this.#directory(session, publication.resource, signal)
    signal.throwIfAborted()
    const index = '/' + (publication.resource?.index ?? 'index.html')
    const files = directory ? directory.listFiles().map(filePath => ({
      path: '/' + filePath, open: async () => directory.openFile(filePath)!,
    })) : [{path: index, mimeType: 'text/html; charset=utf-8', bytes: Buffer.from(publication.document)}]
    return new View({files, index, policy: 'embedded', resource: {
      stream: (after, connection, response) => {
        observe(response)
        return this.#output(session, publication, after, connection)
      },
    }, authorize, call: async (action, input, request, connection) => {
      const signal = AbortSignal.any([this.#lifetime.signal, connection, AbortSignal.timeout(20000)])
      const client = await this.#connect(session, signal)
      try {
        if (action === 'send' && input !== undefined && !publication.retained) return await client.writeSessionInput(session, {value: input, requestId: request ?? crypto.randomUUID()}, signal)
        if (action === 'session') {
          const {persist, status} = await client.readSession(session, signal)
          return {persist, status}
        }
        if (action !== 'history') throw new HTTPError(404, 'Unknown port operation')
        if (!isObject(input) || !(input.after === null || typeof input.after === 'string')
          || !(input.cursor === null || typeof input.cursor === 'string')) throw new HTTPError(400, 'Invalid history position')
        const state = await client.readSession(session, signal)
        const page = await client.history.readEntries(session, {limit: 100, ...(input.cursor ? {cursor: input.cursor} : input.after ? {from: input.after} : {})}, signal)
        const entries: {type: string; value: Value}[] = []
        const visible = historyValues(session, query => client.history.readValue(query, signal))
        let output: string | null = null
        for (const entry of page.entries) {
          const type = primaryPort(entry, state.call.id)
          if (!type || entry.position === input.after) continue
          const value = await visible(entry, 'content')
          if (type === 'io.output') output = entry.position
          if (!readPublication(value)) entries.push({type, value})
        }
        return {entries, position: page.entries.at(-1)?.position ?? input.after, cursor: page.next, output, outcome: state.call.outcome?.status ?? null}
      } finally {client.dispose()}
    }}, this.#log)
  }

  async #ready(lease: Lease, signal: AbortSignal) {
    if (lease.waiters !== undefined && !lease.view?.closing) {
      lease.waiters++
      try {
        await interrupted(lease.url, signal)
        await lease.authorize(signal)
        signal.throwIfAborted()
        lease.waiters = undefined
      } catch (error) {
        // Once published the session owns the origin independently of the opener.
        // A pending attachment without a borrower can release immediately.
        if (lease.waiters !== undefined && --lease.waiters === 0) {
          try {await lease.close()} catch (cleanup) {throw new AggregateError([error, cleanup], 'View opening and release failed')}
        }
        throw error
      }
    }
    if (lease.view?.closing) throw new HTTPError(410, 'Publication view is closing')
    return lease
  }

  release(session: string, source?: Publication['source'], drain?: AbortSignal) {
    if (this.#leases.size) return this.#release(lease => lease.session === session
      && (!source || lease.source?.surface === source.surface && lease.source.revision === source.revision), drain)
  }

  async close(): Promise<void> {
    this.#lifetime.abort()
    await this.#release()
  }

  #release(matches?: (lease: Lease) => boolean, drain?: AbortSignal) {
    const closing: Promise<void>[] = []
    for (const lease of this.#leases.values()) if (!matches || matches(lease)) closing.push(lease.close(drain))
    if (closing.length) return Promise.allSettled(closing).then(results => {
      const failures = results.filter(result => result.status === 'rejected')
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'View release is unconfirmed')
    })
  }

  async *#output(session: string, publication: Publication, after: Value, connection: AbortSignal) {
    if (after !== null && typeof after !== 'string') throw new HTTPError(400, 'Expected a session output position')
    const signal = AbortSignal.any([this.#lifetime.signal, connection])
    const client = await this.#connect(session, signal)
    try {
      for await (const event of await client.streamSessionEvents(session, after === null ? {} : {after}, signal)) {
        const updated = event.type === 'output' && readPublication(event.value)
        if (updated && updated.source.surface === publication.source.surface && updated.source.revision > publication.source.revision)
          throw new HTTPError(410, 'Publication was replaced. Reopen the session interface.')
        yield event
      }
    } finally {client.dispose()}
  }

  #find(id: string) {
    for (const lease of this.#leases.values()) {
      if (lease.view?.id === id && !lease.view.closing) return lease
    }
  }

  async #target(id: string, client: Pick<Client, 'readSession'>, request: IncomingMessage, connection: ServerResponse | Duplex, signal: AbortSignal) {
    const lease = this.#find(id)
    if (!lease) throw new HTTPError(404, 'Unknown web view')
    await client.readSession(lease.session, signal)
    await this.#ready(lease, signal)
    const view = lease.view
    const prefix = '/views/' + id
    if (!view || !request.url?.startsWith(prefix + '/')) throw new HTTPError(404, 'Unknown web view')
    addAbortSignal(lease.signal, connection)
    return {view, target: '/' + view.id + request.url.slice(prefix.length)}
  }

  async upgrade(id: string, client: Pick<Client, 'readSession'>, request: IncomingMessage, socket: Duplex, head: Buffer, port: number) {
    const {view, target} = await this.#target(id, client, request, socket, this.#lifetime.signal)
    if (view instanceof View) throw new HTTPError(404, 'Unknown application view')
    await view.upgrade(request, socket, head, port, target)
  }

  async serve(id: string, client: Pick<Client, 'readSession'>, request: IncomingMessage, response: ServerResponse, port: number, signal: AbortSignal): Promise<void> {
    const {view, target} = await this.#target(id, client, request, response, AbortSignal.any([this.#lifetime.signal, signal]))
    await view.serve(request, response, port, target)
  }

  // Only an explicitly opened loopback origin can borrow its original view.
  // Translate the validated browser request into the view's private mount.
  #local(request: IncomingMessage, connection: ServerResponse | Duplex, port: number) {
    if (!this.#origin) return
    const origin = 'http://' + request.headers.host
    const lease = this.#leases.get(origin)
    const view = lease?.view
    if (!view || view.closing) return
    if (request.headers.origin !== undefined && request.headers.origin !== origin
      || !request.url?.startsWith('/') || request.url.startsWith('//')) throw new HTTPError(403, 'Unknown publication origin')
    if (view instanceof PackageView && request.url.startsWith('/.berry/') && bearer(request) !== view.id)
      throw new HTTPError(403, 'Invalid session interface credential')
    const target = '/' + view.id + request.url
    request.headers.host = '127.0.0.1:' + port
    if (request.headers.origin) request.headers.origin = 'http://' + request.headers.host
    // The shared listener outlives this view, including its upgraded sockets.
    addAbortSignal(lease.signal, connection)
    return {view, target}
  }

  async handleLocal(request: IncomingMessage, response: ServerResponse, port: number) {
    const local = this.#local(request, response, port)
    if (!local) return false
    await local.view.serve(request, response, port, local.target, {mount: ''})
    return true
  }

  async upgradeLocal(request: IncomingMessage, socket: Duplex, head: Buffer, port: number) {
    const local = this.#local(request, socket, port)
    if (!local) return false
    if (local.view instanceof View) throw new HTTPError(404, 'Unknown application view')
    await local.view.upgrade(request, socket, head, port, local.target)
    return true
  }
}
