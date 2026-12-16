import type { IncomingMessage, ServerResponse } from 'node:http'
import type {FileContent} from '../utils/file-reader.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type {Value} from '../runtime/memory/value.ts'
import {HTTPError, body, refusal} from './request.ts'
import {serveFile} from './file-response.ts'
import {Listener} from './listener.ts'
import {Logger} from '../utils/log.ts'
import {serveEvents} from './events.ts'

// Bound application JSON independently of file transfers and session admission.
const requestBytes = 8 * 1024 * 1024

export type ViewContent = Readonly<{
  files: readonly (Readonly<{path: string; mimeType: string; bytes: Uint8Array | ((signal: AbortSignal) => Promise<Uint8Array>)}>
    | Readonly<{path: string; open(signal: AbortSignal): Promise<FileContent>}>)[]
  index?: string
  authorize?(signal: AbortSignal): Promise<void>
  call?(name: string, input: Value | undefined, requestId: string | undefined, signal: AbortSignal): Promise<Value>
  inspect?(id: string): Value | Promise<Value>
  policy?: 'embedded' | 'mcp-sandbox'
  clientScript?: string
  // The owned Computer callback may expose this listener on another loopback
  // port. Only that exact live mapping joins the original origin authority.
  forwardedOrigin?(): string | undefined
  file?(path: string, signal: AbortSignal): Promise<FileContent | undefined>
  upload?(request: IncomingMessage, signal: AbortSignal): Promise<Value>
  // A resource that changes, as a terminal's screen does, answers a read
  // after its known revision as soon as it changes, or after a quiet while.
  resource?: Readonly<{read?(): Promise<Value>; send?(input: Value | undefined): Promise<Value>; observe?(after: number, signal: AbortSignal): Promise<Value>;
    stream?(parameters: Value, signal: AbortSignal, response: ServerResponse): AsyncIterable<Value>}>
}>

// An ordinary HTTP origin. The unguessable path grants this view's operations,
// never the owner API. Separate listeners prevent cross-view DOM/storage access.
export class View {
  readonly #content: Omit<ViewContent, 'files'>
  readonly #files: ReadonlyMap<string, ViewContent['files'][number]>
  readonly id = randomBytes(32).toString('hex')
  readonly #listener: Listener
  #pending = 0

  constructor(content: ViewContent, log = Logger.silent()) {
    const {index, policy, clientScript, call, inspect, file, upload, resource, forwardedOrigin, authorize} = content
    this.#content = {...(index && {index}), ...(authorize && {authorize: authorize.bind(content)}), ...(call && {call: call.bind(content)}), ...(inspect && {inspect: inspect.bind(content)}),
      ...(policy === undefined ? {} : {policy}), ...(clientScript === undefined ? {} : {clientScript}),
      ...(file ? {file: file.bind(content)} : {}),
      ...(upload ? {upload: upload.bind(content)} : {}),
      ...(forwardedOrigin ? {forwardedOrigin: forwardedOrigin.bind(content)} : {}),
      ...(resource ? {resource: {...(resource.read && {read: resource.read.bind(resource)}), ...(resource.send && {send: resource.send.bind(resource)}),
        ...(resource.stream ? {stream: resource.stream.bind(resource)} : {}),
        ...(resource.observe ? {observe: resource.observe.bind(resource)} : {})}} : {})}
    const files = content.files.map(item => 'bytes' in item
      ? {path: item.path, mimeType: item.mimeType, bytes: typeof item.bytes === 'function' ? item.bytes.bind(item) : new Uint8Array(item.bytes)}
      : {path: item.path, open: item.open.bind(item)})
    if (files.some(file => !file.path.startsWith('/') || file.path.includes('\\') || file.path.includes('\0'))
      || new Set(files.map(file => file.path)).size !== files.length) throw new Error('Invalid view file paths')
    this.#files = new Map(files.map(file => [file.path, file]))
    if (index ? !this.#files.has(index) : files.length || !resource) throw new Error('View index is missing')
    this.#listener = new Listener(this.serve.bind(this), undefined, undefined, undefined, log.scope('view'))
  }

  get closed(): Promise<void> {return this.#listener.closed}
  get closing(): boolean {return this.#listener.closing}

  async listen(port = 0): Promise<string> {
    return `${await this.#listener.listen(port)}/${this.id}/`
  }

  close(): Promise<void> {
    return this.#listener.close()
  }

  async serve(request: IncomingMessage, response: ServerResponse, port: number, target = request.url, {mount = '/' + this.id}: {mount?: string} = {}): Promise<void> {
    const forwarded = this.#content.forwardedOrigin?.()
    const origin = forwarded && /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(forwarded) && request.headers.host === new URL(forwarded).host
      ? forwarded : `http://127.0.0.1:${port}`
    const host = new URL(origin).host
    const lifetime = new AbortController()
    const closed = () => lifetime.abort()
    response.once('close', closed)
    response.setHeader('cache-control', 'no-store')
    response.setHeader('x-content-type-options', 'nosniff')
    response.setHeader('referrer-policy', 'no-referrer')
    const ancestors = 'http://127.0.0.1:* http://localhost:*'
    // Ordinary local applications choose their web dependencies. Restricted UI
    // publications retain their own profile; origin/API isolation is separate.
    // Passive previews run in opaque child frames and bounded blob workers.
    // Their own CSP restricts executable bytes; the publication still grants
    // no network access, runtime API or external frame origin. Books resolve
    // their sections and styles as in-memory blobs; a parent's CSP must admit
    // those same passive resources or its child preview cannot display them.
    const preview = this.#content.policy === 'embedded'
    const connections = [this.#content.resource || this.#content.call ? "'self'" : '', preview ? 'blob:' : ''].filter(Boolean).join(' ') || "'none'"
    response.setHeader('content-security-policy', preview || this.#content.policy === 'mcp-sandbox'
      ? `default-src 'none'; script-src 'self' 'unsafe-inline'${preview ? " blob: 'wasm-unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'${preview ? ' blob:' : ''}; font-src 'self' data:${preview ? ' blob:' : ''}; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src ${connections}; object-src 'none'; base-uri 'self'; form-action 'none'; frame-src 'self'; worker-src ${preview ? 'blob:' : "'none'"}; frame-ancestors ${ancestors}`
      : `frame-ancestors ${ancestors}`)
    const json = (value: Value, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(value))
    }
    try {
      if (request.headers.host !== host
        || request.headers.origin !== undefined && request.headers.origin !== origin) throw new HTTPError(403, 'Host or Origin is not allowed')
      if (!target?.startsWith('/') || target.startsWith('//') || target.length > 4096) throw new HTTPError(400, 'Invalid request URL')
      const url = new URL(target, origin)
      // Browsers probe this origin-level URL when a document has no icon link.
      // It exposes no packaged content or capabilities outside the scoped path.
      if (target === '/favicon.ico' && (request.method === 'GET' || request.method === 'HEAD')) {
        response.writeHead(204)
        response.end()
        return
      }
      const parts = url.pathname.split('/')
      const supplied = Buffer.from(parts[1] ?? '')
      const expected = Buffer.from(this.id)
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new HTTPError(404, 'Unknown view')
      await this.#content.authorize?.(lifetime.signal)
      let path: string
      try { path = '/' + decodeURIComponent(parts.slice(2).join('/')) }
      catch { throw new HTTPError(400, 'Invalid encoded path') }
      if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '..' || part === '.')) throw new HTTPError(400, 'Invalid view path')
      if (path.startsWith('/api/')) {
        if (path === '/api/stream' && request.method === 'GET' && this.#content.resource?.stream
          && [...url.searchParams.keys()].join(',') === 'parameters') {
          const parameters = JSON.parse(url.searchParams.get('parameters')!) as Value
          return await serveEvents(response, this.#content.resource.stream(parameters, lifetime.signal, response), lifetime.signal)
        }
        if (path === '/api/files' && this.#content.upload && request.method === 'POST' && !url.search) {
          if (this.#pending >= 4) throw new HTTPError(429, 'View request admission is unavailable')
          this.#pending++
          try {json(await this.#content.upload(request, lifetime.signal), 201)}
          finally {this.#pending--}
          return
        }
        // A waiting observation takes no admission slot: each view keeps one
        // open, and the person's keys must never queue behind it.
        const after = url.searchParams.get('after')
        if (path === '/api/resource' && this.#content.resource?.observe && request.method === 'GET' && after !== null
          && url.search === '?after=' + after && /^(0|[1-9][0-9]{0,15})$/.test(after)) {
          json(await this.#content.resource.observe(Number(after), lifetime.signal))
          return
        }
        if (path === '/api/resource' && this.#content.resource && !url.search) {
          if (this.#pending >= 4) throw new HTTPError(429, 'View request admission is unavailable')
          this.#pending++
          try {
            if (request.method === 'GET' && this.#content.resource.read) json(await this.#content.resource.read())
            else if (request.method === 'POST' && this.#content.resource.send) json(await this.#content.resource.send(await body(request, requestBytes) as Value))
            else throw new HTTPError(405, 'Method not allowed')
          } finally {this.#pending--}
          return
        }
        if (path === '/api/client.js' && this.#content.clientScript !== undefined && !url.search && request.method === 'GET') {
          response.writeHead(200, {'content-type': 'application/javascript; charset=utf-8'})
          response.end(this.#content.clientScript)
          return
        }
        if (url.search || this.#pending >= 4) throw new HTTPError(429, 'View request admission is unavailable')
        this.#pending++
        try {
          const operation = parts[3], id = decodeURIComponent(parts[4] ?? '')
          if (parts.length !== 5 || !id) throw new HTTPError(404, 'Unknown API endpoint')
          if (operation === 'calls' && request.method === 'POST' && this.#content.call) {
            const input = await body(request, requestBytes)
            if (!isObject(input) || !hasKeys(input, [], ['input', 'requestId'])) throw new HTTPError(400, 'Invalid view call')
            const key = input.requestId
            if (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(key))) throw new HTTPError(400, 'Invalid requestId')
            json(await this.#content.call(id, input.input as Value | undefined, key, lifetime.signal), 202)
          } else if (operation === 'executions' && request.method === 'GET' && this.#content.inspect) json(await this.#content.inspect(id))
          else throw new HTTPError(404, 'Unknown API endpoint')
        } finally { this.#pending-- }
      } else if (request.method === 'GET' || request.method === 'HEAD') {
        // Keep the browser base URL in the index directory so relative assets
        // resolve inside this publication even for a nested entry document.
        if (path === '/' && !this.#content.index) throw new HTTPError(404, 'This view exposes a resource')
        if (path === '/' && this.#content.index && (parts.length === 2 || this.#content.index.lastIndexOf('/') > 0)) {
          const index = this.#content.index.lastIndexOf('/') > 0 ? this.#content.index.split('/').map(encodeURIComponent).join('/') : '/'
          response.writeHead(307, {location: mount + index + url.search}).end()
          return
        }
        const selected = this.#files.get(path === '/' ? this.#content.index! : path)
        if (!selected) {
          const file = await this.#content.file?.(path, lifetime.signal)
          if (!file) throw new HTTPError(404, 'File not found')
          await serveFile(file, request, response, lifetime.signal)
          return
        }
        if ('open' in selected) await serveFile(await selected.open(lifetime.signal), request, response, lifetime.signal, 'inline')
        else {
          // Packaged decoders are loaded only when requested, not copied for
          // every mounted publication. The request owns cancellation.
          const bytes = typeof selected.bytes === 'function' ? await selected.bytes(lifetime.signal) : selected.bytes
          response.writeHead(200, { 'content-type': selected.mimeType, 'content-length': bytes.byteLength })
          response.end(request.method === 'HEAD' ? undefined : bytes)
        }
      } else throw new HTTPError(405, 'Method not allowed')
    } catch (error) {
      if (response.headersSent || response.destroyed) response.destroy()
      else {const {status, body} = refusal(error); json(body, status)}
      // Listener owns failure diagnostics; the public refusal keeps its status.
      if (!(error instanceof HTTPError) && !lifetime.signal.aborted) throw error
    } finally { response.removeListener('close', closed) }
  }
}
