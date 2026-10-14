import {createServer, type IncomingMessage, type ServerResponse, type Server} from 'node:http'

export type RequestHandler = (request: IncomingMessage, response: ServerResponse, port: number) => Promise<void>

// Socket ownership is independent of the machines whose requests it carries.
// The actual bound port is supplied by this owner, never by forwarded headers.
export class Listener {
  readonly closed: Promise<void>
  readonly #server: Server
  readonly #bind: 'loopback' | 'all-ipv4'
  readonly #settle: (error?: unknown) => void
  #port: number | undefined
  #opening: Promise<string> | undefined
  #closing: Promise<void> | undefined
  #failure: unknown

  constructor(handler: RequestHandler, bind: 'loopback' | 'all-ipv4' = 'loopback', maximumConnections = 32) {
    if (!['loopback', 'all-ipv4'].includes(bind) || !Number.isSafeInteger(maximumConnections) || maximumConnections < 0)
      throw new Error('Invalid HTTP listener configuration')
    this.#bind = bind
    let settle!: (error?: unknown) => void
    this.closed = new Promise<void>((resolve, reject) => {settle = error => error === undefined ? resolve() : reject(error)})
    this.#settle = settle
    void this.closed.catch(() => {})
    this.#server = createServer({requestTimeout: 300000, headersTimeout: 10000, maxHeaderSize: 8192}, (request, response) => {
      if (this.#port === undefined || this.#closing) {response.writeHead(503).end(); return}
      void handler(request, response, this.#port).catch(() => {
        if (response.destroyed || response.writableEnded) return
        if (response.headersSent) response.destroy()
        else response.writeHead(500, {'content-type': 'application/json', connection: 'close'}).end('{"error":"HTTP request failed"}')
      })
    })
    // Zero selects Node's default, without assigning maxConnections=0 (which
    // means reject every socket on recent Node versions).
    if (maximumConnections) this.#server.maxConnections = maximumConnections
    // A shared keep-alive socket can carry unrelated machine requests. A
    // lifetime request counter makes Node reject valid pipelined work with 503
    // before the machine admission handler; idle/header timeouts own transport.
    this.#server.on('error', error => {
      if (this.#port === undefined) return
      this.#failure = error
      void this.close()
    })
  }

  listen(port = 0): Promise<string> {
    if (!Number.isInteger(port) || port < 0 || port > 65535 || this.#opening || this.#closing) return Promise.reject(new Error('Invalid server listen'))
    return this.#opening = new Promise<string>((resolve, reject) => {
      const failed = (error: Error) => {this.#server.off('listening', opened); reject(error)}
      const opened = () => {
        this.#server.off('error', failed)
        this.#port = (this.#server.address() as {port: number}).port
        resolve(`http://127.0.0.1:${this.#port}`)
      }
      this.#server.once('error', failed)
      this.#server.once('listening', opened)
      this.#server.listen(port, this.#bind === 'all-ipv4' ? '0.0.0.0' : '127.0.0.1')
    })
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      // Joining bind first avoids removing its handle before Node emits the
      // listening/error receipt. Admission already refuses while closing.
      await this.#opening?.catch(() => {})
      await new Promise<void>(resolve => {
        this.#server.close(() => resolve())
        this.#server.closeAllConnections()
      })
      this.#settle(this.#failure)
    })()
  }
}
