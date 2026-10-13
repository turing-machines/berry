import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Json } from '../machine/memory/value.ts'
import { HTTPError, body, object } from './request.ts'
import {serveFile} from './files.ts'

export type SiteContent = Readonly<{
  files: readonly (Readonly<{path: string; mimeType: string; bytes: Uint8Array}>
    | Readonly<{path: string; file: {root: string; get(root: string): Promise<Json>}}>)[]
  index: string
  call(name: string, input: Json | undefined, requestId: string): Promise<Json>
  inspect(id: string): Json | Promise<Json>
  policy?: 'embedded' | 'mcp-sandbox'
  clientScript?: string
  file?(path: string, signal: AbortSignal): Promise<{root: string; get(root: string): Promise<Json>} | undefined>
  resource?: Readonly<{read(): Promise<Json>; send(input: Json | undefined): Promise<Json>}>
}>

// An ordinary HTTP origin. The unguessable path grants this site's operations,
// never the owner API. Separate listeners prevent cross-site DOM/storage access.
export class Site {
  readonly #content: Omit<SiteContent, 'files'>
  readonly #files: ReadonlyMap<string, SiteContent['files'][number]>
  readonly #key = randomBytes(32).toString('hex')
  readonly #http
  #url: string | undefined
  #closing: Promise<void> | undefined
  #pending = 0

  constructor(content: SiteContent) {
    const {index, policy, clientScript, call, inspect, file, resource} = content
    this.#content = {index, call: call.bind(content), inspect: inspect.bind(content),
      ...(policy === undefined ? {} : {policy}), ...(clientScript === undefined ? {} : {clientScript}),
      ...(file ? {file: file.bind(content)} : {}),
      ...(resource ? {resource: {read: resource.read.bind(resource), send: resource.send.bind(resource)}} : {})}
    const files = content.files.map(item => 'bytes' in item
      ? {path: item.path, mimeType: item.mimeType, bytes: new Uint8Array(item.bytes)}
      : {path: item.path, file: {root: item.file.root, get: item.file.get.bind(item.file)}})
    if (files.some(file => !file.path.startsWith('/') || file.path.includes('\\') || file.path.includes('\0'))
      || new Set(files.map(file => file.path)).size !== files.length) throw new Error('Invalid site file paths')
    this.#files = new Map(files.map(file => [file.path, file]))
    if (!this.#files.has(index)) throw new Error('Site index is missing')
    this.#http = createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 }, (request, response) => {
      void this.#handle(request, response)
    })
    this.#http.maxConnections = 32
    this.#http.maxRequestsPerSocket = 100
  }

  async listen(): Promise<string> {
    if (this.#url || this.#closing) throw new Error('Site listener is already used')
    await new Promise<void>((resolve, reject) => {
      this.#http.once('error', reject)
      this.#http.listen(0, '127.0.0.1', () => { this.#http.removeListener('error', reject); resolve() })
    })
    this.#url = `http://127.0.0.1:${(this.#http.address() as {port: number}).port}`
    return `${this.#url}/${this.#key}/`
  }

  close(): Promise<void> {
    return this.#closing ??= new Promise(resolve => {
      this.#http.close(() => resolve())
      this.#http.closeAllConnections()
    })
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const lifetime = new AbortController()
    const closed = () => lifetime.abort()
    response.once('close', closed)
    const timer = setTimeout(() => {lifetime.abort(); response.destroy()}, 15000)
    response.setHeader('cache-control', 'no-store')
    response.setHeader('x-content-type-options', 'nosniff')
    response.setHeader('referrer-policy', 'no-referrer')
    // The scoped HTTP gateway supplies its admitted embedding origin. The
    // site capability and its original Host/Origin checks still gate requests.
    // Ordinary browser requests cannot set this header without a preflight.
    const clientOrigin = request.headers['x-berry-client-origin']
    let ancestors = 'http://127.0.0.1:* http://localhost:*'
    if (typeof clientOrigin === 'string') {
      try {
        const client = new URL(clientOrigin)
        if (client.origin === clientOrigin && ['http:', 'https:'].includes(client.protocol)) ancestors += ' ' + clientOrigin
      } catch {}
    }
    // Ordinary local applications choose their web dependencies. Restricted UI
    // publications retain their own profile; origin/API isolation is separate.
    response.setHeader('content-security-policy', this.#content.policy === 'embedded' || this.#content.policy === 'mcp-sandbox'
      ? `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-src ${this.#content.policy === 'mcp-sandbox' ? "'self'" : "'none'"}; worker-src 'none'; frame-ancestors ${ancestors}`
      : `frame-ancestors ${ancestors}`)
    const json = (value: Json, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(value))
    }
    try {
      if (!this.#url || this.#closing) throw new HTTPError(503, 'Site is unavailable')
      if (request.headers.host !== new URL(this.#url).host
        || request.headers.origin !== undefined && request.headers.origin !== this.#url) throw new HTTPError(403, 'Host or Origin is not allowed')
      if (!request.url?.startsWith('/') || request.url.startsWith('//') || request.url.length > 4096) throw new HTTPError(400, 'Invalid request URL')
      const url = new URL(request.url, this.#url)
      // Browsers probe this origin-level URL when a document has no icon link.
      // It exposes no packaged content or capabilities outside the scoped path.
      if (request.url === '/favicon.ico' && (request.method === 'GET' || request.method === 'HEAD')) {
        response.writeHead(204)
        response.end()
        return
      }
      const parts = url.pathname.split('/')
      const supplied = Buffer.from(parts[1] ?? '')
      const expected = Buffer.from(this.#key)
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new HTTPError(404, 'Unknown site')
      let path: string
      try { path = '/' + decodeURIComponent(parts.slice(2).join('/')) }
      catch { throw new HTTPError(400, 'Invalid encoded path') }
      if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '..' || part === '.')) throw new HTTPError(400, 'Invalid site path')
      if (path.startsWith('/api/')) {
        if (path === '/api/resource' && this.#content.resource && !url.search) {
          if (this.#pending >= 4) throw new HTTPError(429, 'Site request admission is unavailable')
          this.#pending++
          try {
            if (request.method === 'GET') json(await this.#content.resource.read())
            else if (request.method === 'POST') json(await this.#content.resource.send(await body(request) as Json))
            else throw new HTTPError(405, 'Method not allowed')
          } finally {this.#pending--}
          return
        }
        if (path === '/api/client.js' && this.#content.clientScript !== undefined && !url.search && request.method === 'GET') {
          response.writeHead(200, {'content-type': 'application/javascript; charset=utf-8'})
          response.end(this.#content.clientScript)
          return
        }
        if (url.search || this.#pending >= 4) throw new HTTPError(429, 'Site request admission is unavailable')
        this.#pending++
        try {
          const operation = parts[3], id = decodeURIComponent(parts[4] ?? '')
          if (parts.length !== 5 || !id) throw new HTTPError(404, 'Unknown API endpoint')
          if (operation === 'calls' && request.method === 'POST') {
            const input = object(await body(request), ['requestId', 'input'])
            if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(input.requestId)) throw new HTTPError(400, 'Invalid requestId')
            json(await this.#content.call(id, input.input, input.requestId), 202)
          } else if (operation === 'executions' && request.method === 'GET') json(await this.#content.inspect(id))
          else throw new HTTPError(404, 'Unknown API endpoint')
        } finally { this.#pending-- }
      } else if (request.method === 'GET' || request.method === 'HEAD') {
        const selected = this.#files.get(path === '/' ? this.#content.index : path)
        if (!selected) {
          const file = await this.#content.file?.(path, lifetime.signal)
          if (!file) throw new HTTPError(404, 'File not found')
          await serveFile(file.get, file.root, request, response, lifetime.signal, () => {})
          return
        }
        if ('file' in selected) await serveFile(selected.file.get, selected.file.root, request, response, lifetime.signal, () => {}, 'inline')
        else {
          response.writeHead(200, { 'content-type': selected.mimeType, 'content-length': selected.bytes.byteLength })
          response.end(request.method === 'HEAD' ? undefined : selected.bytes)
        }
      } else throw new HTTPError(405, 'Method not allowed')
    } catch (error) {
      if (response.headersSent || response.destroyed) response.destroy()
      else json({ error: error instanceof Error ? error.message : 'Site operation was rejected' }, error instanceof HTTPError ? error.status : 409)
    } finally { clearTimeout(timer); response.removeListener('close', closed) }
  }
}
