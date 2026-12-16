import {randomBytes} from 'node:crypto'
import {request as send, type IncomingMessage, type ServerResponse, type OutgoingHttpHeaders} from 'node:http'
import type {Duplex} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import type {OpenApplication} from './application.ts'
import {transferIdleMs} from '../../server/routes.ts'
import {Listener} from '../../server/listener.ts'
import {tunnel} from '../../server/http-forward.ts'
import {HTTPError} from '../../server/request.ts'
import type {Logger} from '../../utils/log.ts'

type Owner = Awaited<ReturnType<OpenApplication>>

// The published view borrows one incarnation. Releasing the view closes its
// network connections and its observation; only Computer can stop the child.
export class ProcessView {
  readonly id = randomBytes(32).toString('hex')
  readonly #listener: Listener
  readonly #authorize: (signal: AbortSignal) => Promise<void>
  readonly #lifetime = new AbortController()
  readonly #endpoint: ReturnType<Owner['endpoint']>
  readonly #closed: Promise<void>

  constructor(open: () => Promise<Owner>, instance: string, authorize: (signal: AbortSignal) => Promise<void>, log?: Logger) {
    this.#authorize = authorize
    this.#listener = new Listener(this.serve.bind(this), undefined, undefined, this.upgrade.bind(this), log)
    const owned = new AsyncDisposableStack(), stop = () => {void this.close()}
    this.#endpoint = Promise.resolve().then(async () => {
      this.#lifetime.signal.throwIfAborted()
      const borrow = await open()
      owned.defer(borrow.release.bind(borrow))
      void borrow.done.then(stop, stop)
      this.#lifetime.signal.throwIfAborted()
      if (borrow.instance !== instance) throw new HTTPError(410, 'The original application is unavailable')
      const endpoint = await borrow.endpoint(this.#lifetime.signal)
      if (endpoint.close) owned.defer(endpoint.close.bind(endpoint))
      return endpoint
    })
    // The socket can close before attachment finishes. Keep the observation
    // until its original endpoint and process owner both acknowledge release.
    this.#closed = this.#listener.closed.finally(async () => {
      this.#lifetime.abort()
      await this.#endpoint.catch(() => {})
      await owned.disposeAsync()
    })
    void this.#closed.catch(() => {})
    void this.#endpoint.catch(stop)
  }
  get closed() {return this.#closed}
  get closing() {return this.#lifetime.signal.aborted}
  async listen() {await this.#endpoint; return (await this.#listener.listen()) + '/' + this.id + '/'}
  close(): Promise<void> {
    this.#lifetime.abort()
    void this.#listener.close()
    return this.closed
  }
  async #request(input: IncomingMessage, port: number, target: string | undefined, signal: AbortSignal, websocket: boolean) {
    const host = '127.0.0.1:' + port
    if (input.headers.host !== host || input.headers.origin && input.headers.origin !== 'http://' + host)
      throw new HTTPError(403, 'Unknown application origin')
    const prefix = '/' + this.id + '/'
    if (!target?.startsWith(prefix)) throw new HTTPError(404, 'Unknown application')
    await this.#authorize(signal)
    const endpoint = await this.#endpoint
    signal.throwIfAborted()
    // Runtime credentials, placement cookies and forwarding headers belong to
    // the authenticated transport. The application receives only its HTTP data.
    const headers: OutgoingHttpHeaders = {}
    for (const key of ['accept', 'accept-language', 'content-type', 'content-length', 'range',
      'if-none-match', 'if-modified-since', ...(websocket ? ['sec-websocket-key','sec-websocket-version','sec-websocket-protocol'] : [])]) {
      if (input.headers[key] !== undefined) headers[key] = input.headers[key]
    }
    if (websocket) {headers.upgrade = 'websocket'; headers.connection = 'Upgrade'}
    const upstream = send({...endpoint, agent: false, path: target.slice(prefix.length - 1), method: input.method, headers, signal})
    upstream.setTimeout(transferIdleMs, () => upstream.destroy(new Error('Application connection timed out')))
    return upstream
  }
  async serve(input: IncomingMessage, output: ServerResponse, port: number, target = input.url, {mount = '/' + this.id}: {mount?: string} = {}) {
    const disconnected = new AbortController(), cancel = () => disconnected.abort()
    output.once('close', cancel)
    try {
      const signal = AbortSignal.any([this.#lifetime.signal, disconnected.signal])
      const upstream = await this.#request(input, port, target, signal, false)
      const response = new Promise<IncomingMessage>((resolve, reject) => {upstream.once('response', resolve); upstream.once('error', reject)})
      input.pipe(upstream)
      const reply = await response
      const location = reply.headers.location
      if (location && [301, 302, 303, 307, 308].includes(reply.statusCode ?? 0)) {
        const base = new URL(target!.slice(this.id.length + 1), 'http://application')
        const next = new URL(location, base)
        if (next.origin !== base.origin) {reply.destroy(); throw new HTTPError(502, 'Application redirect leaves its origin')}
        output.setHeader('location', mount + next.pathname + next.search + next.hash)
      }
      for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'content-encoding']) {
        if (reply.headers[key] !== undefined) output.setHeader(key, reply.headers[key]!)
      }
      output.setHeader('content-security-policy', "frame-ancestors 'self'; object-src 'none'; base-uri 'self'")
      if (!output.hasHeader('content-type')) output.setHeader('content-type', 'application/octet-stream')
      output.setHeader('cache-control', 'no-store')
      output.setHeader('x-content-type-options', 'nosniff')
      output.setHeader('referrer-policy', 'no-referrer')
      output.writeHead(reply.statusCode ?? 502)
      await pipeline(reply, output, {signal})
    } finally {output.off('close', cancel)}
  }
  async upgrade(input: IncomingMessage, socket: Duplex, head: Buffer, port: number, target = input.url) {
    if (input.headers.upgrade?.toLowerCase() !== 'websocket') throw new HTTPError(400, 'Expected a WebSocket upgrade')
    const disconnected = new AbortController(), cancel = () => disconnected.abort()
    socket.once('close', cancel)
    try {
      const signal = AbortSignal.any([this.#lifetime.signal, disconnected.signal])
      const upstream = await this.#request(input, port, target, signal, true)
      await new Promise<void>((resolve, reject) => {
        upstream.once('error', reject)
        upstream.once('response', response => {response.destroy(); reject(new HTTPError(502, 'Application declined the upgrade'))})
        upstream.once('upgrade', (response, peer, initial) => {
          const accept = response.headers['sec-websocket-accept']
          if (!accept) {peer.destroy(); reject(new HTTPError(502, 'Application declined the upgrade')); return}
          const protocol = response.headers['sec-websocket-protocol']
          socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept
            + (protocol ? '\r\nSec-WebSocket-Protocol: ' + protocol : '') + '\r\n\r\n')
          void tunnel(socket, head, peer, initial, signal).then(resolve, reject)
        })
        upstream.end()
      })
    } finally {socket.off('close', cancel)}
  }
}
