import {createServer, type IncomingMessage, type ServerResponse, type Server} from 'node:http'
import {transferIdleMs} from './routes.ts'
import {refusal, identifyRequest} from './request.ts'
import {Logger, logError} from '../utils/log.ts'
import type {Duplex} from 'node:stream'

export type RequestHandler = (request: IncomingMessage, response: ServerResponse, port: number) => Promise<void>
export type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer, port: number) => Promise<void>

// Socket ownership is independent of the runtimes whose requests it carries.
// The actual bound port is supplied by this owner, never by forwarded headers.
export class Listener {
  readonly closed: Promise<void>
  readonly #server: Server
  readonly #bind: 'loopback' | 'all-ipv4'
  readonly #log: Logger
  readonly #upgraded = new Set<Duplex>()
  readonly #settle: (error?: unknown) => void
  #port: number | undefined
  #opening: Promise<string> | undefined
  #closing: Promise<void> | undefined
  #failure: unknown

  constructor(handler: RequestHandler, bind: 'loopback' | 'all-ipv4' = 'loopback', maximumConnections = 32,
    upgrade?: UpgradeHandler, log = Logger.silent()) {
    if (!['loopback', 'all-ipv4'].includes(bind) || !Number.isSafeInteger(maximumConnections) || maximumConnections < 0)
      throw new Error('Invalid HTTP listener configuration')
    this.#bind = bind
    this.#log = log
    let settle!: (error?: unknown) => void
    this.closed = new Promise<void>((resolve, reject) => {settle = error => error === undefined ? resolve() : reject(error)})
    this.#settle = settle
    void this.closed.catch(() => {})
    // A body arrives at its sender's pace: silence ends it, not a total, so a
    // file within its byte allowance uploads over any link.
    this.#server = createServer({requestTimeout: 0, headersTimeout: 10000, maxHeaderSize: 8192}, (request, response) => {
      identifyRequest(response)
      if (this.#port === undefined || this.#closing) {response.writeHead(503).end(); return}
      if (request.headers['transfer-encoding'] !== undefined || (request.headers['content-length'] ?? '0') !== '0') {
        request.setTimeout(transferIdleMs); request.once('end', () => request.setTimeout(0))
      }
      void handler(request, response, this.#port).catch(error => {
        if ((this.#closing || response.destroyed) && error instanceof DOMException && error.name === 'AbortError') {
          if (!response.destroyed && !response.writableEnded) response.destroy()
          return
        }
        const {status, body} = refusal(error, 500)
        const failed = status >= 500, redacted = body.error.reason === 'REJECTED'
        log.emit(failed ? 'error' : redacted ? 'warn' : 'debug', failed ? 'http.handler-failed' : 'http.request-refused',
          () => ({...((failed || redacted) && logError(error)), statusCode: status, reason: body.error.reason, requestId: identifyRequest(response)}))
        if (response.destroyed || response.writableEnded) return
        if (response.headersSent) response.destroy()
        else {
          // The sender can still be writing its file when admission refuses
          // authority. Keep the wire usable long enough to deliver that refusal.
          // No protected handler receives the discarded request bytes.
          const authority = status === 401 || status === 403
          if (authority) request.resume()
          response.writeHead(status, {'content-type': 'application/json', ...(!authority && {connection: 'close'})}).end(JSON.stringify(body))
        }
      })
    })
    this.#server.on('upgrade', (request, socket, head) => {
      if (!upgrade || this.#port === undefined || this.#closing) {socket.destroy(); return}
      this.#upgraded.add(socket)
      socket.once('close', () => this.#upgraded.delete(socket))
      void upgrade(request, socket, head, this.#port).catch(error => {
        log.emit('error', 'http.upgrade-failed', logError(error))
        socket.destroy()
      })
    })
    // Zero selects Node's default, without assigning maxConnections=0 (which
    // means reject every socket on recent Node versions).
    if (maximumConnections) this.#server.maxConnections = maximumConnections
    // A shared keep-alive socket can carry unrelated runtime requests. A
    // lifetime request counter makes Node reject valid pipelined work with 503
    // before the runtime admission handler; idle/header timeouts own transport.
    this.#server.on('error', error => {
      if (this.#port === undefined) return
      this.#failure = error
      void this.close()
    })
  }

  listen(port = 0): Promise<string> {
    if (!Number.isInteger(port) || port < 0 || port > 65535 || this.#opening || this.#closing) return Promise.reject(new Error('Invalid server listen'))
    const started = this.#log.time()
    return this.#opening = new Promise<string>((resolve, reject) => {
      const failed = (error: Error) => {
        this.#server.off('listening', opened)
        this.#log.emit('error', 'http.listen', {port, outcome: 'failed', durationMs: this.#log.elapsed(started), ...logError(error)})
        reject(error)
      }
      const opened = () => {
        this.#server.off('error', failed)
        this.#port = (this.#server.address() as {port: number}).port
        if (this.#closing) reject(new Error('Server listen was closed'))
        else {
          this.#log.emit('debug', 'http.listen', {port: this.#port, outcome: 'ready', durationMs: this.#log.elapsed(started)})
          resolve(`http://127.0.0.1:${this.#port}`)
        }
      }
      this.#server.once('error', failed)
      this.#server.once('listening', opened)
      // Let the kernel cap connections waiting for accept. Node's backlog of
      // 511 otherwise drops a burst before the admission handler sees it.
      this.#server.listen({port, host: this.#bind === 'all-ipv4' ? '0.0.0.0' : '127.0.0.1', backlog: 0x7fffffff})
    })
  }

  get closing(): boolean {return this.#closing !== undefined}

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const started = this.#log.time()
      // Joining bind first avoids removing its handle before Node emits the
      // listening/error receipt. Admission already refuses while closing.
      await this.#opening?.catch(() => {})
      for (const socket of this.#upgraded) socket.destroy()
      await new Promise<void>(resolve => {
        this.#server.close(() => resolve())
        this.#server.closeAllConnections()
      })
      this.#settle(this.#failure)
      this.#log.emit('debug', 'http.close', {port: this.#port, durationMs: this.#log.elapsed(started)})
    })()
  }
}
