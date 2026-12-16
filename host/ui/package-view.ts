import {randomBytes} from 'node:crypto'
import {addAbortListener} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {Duplex} from 'node:stream'
import {AppVersion} from '../app-version.ts'
import type {Client} from '../../runtime/control/client.ts'
import type {PackageDirectory} from '../../adapters/files/archive.ts'
import {bearer, requestOrigin} from '../../server/admission.ts'
import {http} from '../../server/http.ts'
import {Listener} from '../../server/listener.ts'
import {HTTPError} from '../../server/request.ts'
import {isSessionViewOperation, matchRoute} from '../../server/routes.ts'
import {isIndexRequest, serveDocument, sessionDocument} from '../../server/session-document.ts'
import {staticFiles} from '../../server/static-files.ts'
import type {Logger} from '../../utils/log.ts'

type Access = {session: string; connect(signal: AbortSignal): Promise<Client>; authorize(signal: AbortSignal): Promise<void>; observe?(response: ServerResponse): void; bytes: number}

/** A packaged browser interface borrows the SDK ports of its original session. */
export class PackageView {
  readonly id = randomBytes(32).toString('hex')
  readonly #listener: Listener
  readonly #index: string | undefined
  readonly #files: ReturnType<typeof staticFiles> | AppVersion
  readonly #access: Access
  constructor(directory: PackageDirectory | AppVersion, access: Access, log?: Logger) {
    this.#access = access
    this.#index = directory instanceof AppVersion ? undefined : directory.readText('index.html')
    this.#files = directory instanceof AppVersion ? directory : staticFiles(path => directory.openFile(path))
    this.#listener = new Listener(this.serve.bind(this), undefined, undefined, this.upgrade.bind(this), log)
    if (directory instanceof AppVersion) {
      const ended = addAbortListener(directory.signal, () => {void this.close()})
      void this.closed.then(() => ended[Symbol.dispose](), () => ended[Symbol.dispose]())
    }
  }
  get closed() {return this.#listener.closed}
  get closing() {return this.#listener.closing}
  close() {return this.#listener.close()}
  async listen() {return await this.#listener.listen() + '/' + this.id + '/'}

  async serve(request: IncomingMessage, response: ServerResponse, port: number, target = request.url) {
    const origin = 'http://127.0.0.1:' + port
    requestOrigin(request, port, origin)
    const prefix = '/' + this.id, signal = AbortSignal.timeout(30000)
    const scoped = target?.startsWith(prefix + '/')
    const path = scoped ? target!.slice(prefix.length) : target
    // On loopback the agent SDK uses a root-relative path and its view bearer.
    if (!path || !scoped && !(path.startsWith('/.berry/') && bearer(request) === this.id))
      throw new HTTPError(404, 'Unknown session interface')
    await this.#access.authorize(signal)
    response.setHeader('cache-control', 'no-store')
    response.setHeader('referrer-policy', 'no-referrer')
    response.setHeader('content-security-policy', "frame-ancestors 'none'; base-uri 'self'")
    const entry = isIndexRequest(request, path)
    const render = (html: string) => sessionDocument(html, this.#access.session, this.id)
    if (entry && this.#index !== undefined) {
      return serveDocument(request, response, render(this.#index))
    }
    if (path?.startsWith('/.berry/')) {
      request.url = path.slice('/.berry'.length)
      const route = matchRoute(request.method ?? '', request.url)
      if (route?.session !== this.#access.session || !isSessionViewOperation(route.id))
        throw new HTTPError(403, 'Only this session and its ports are available')
      const client = await this.#access.connect(signal)
      if (route.id === 'streamSessionEvents') this.#access.observe?.(response)
      try {await http({connect: () => client, requestBytes: this.#access.bytes, clientOrigin: origin, publishedHistoryOnly: true})(request, response, port)}
      finally {client.dispose()}
      return
    }
    request.url = path
    if (this.#files instanceof AppVersion) {
      await this.#files.serve(app => app.handle(request, response, port, entry ? {bytes: this.#access.bytes, render} : undefined))
    } else await this.#files(request, response, port)
  }

  async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, port: number, target = request.url) {
    requestOrigin(request, port, 'http://127.0.0.1:' + port)
    const prefix = '/' + this.id
    if (!(this.#files instanceof AppVersion) || !target?.startsWith(prefix + '/') || target.startsWith(prefix + '/.berry/'))
      throw new HTTPError(404, 'Unknown application socket')
    await this.#access.authorize(AbortSignal.timeout(30000))
    request.url = target.slice(prefix.length)
    await this.#files.serve(async app => {
      if (!app.upgrade) throw new HTTPError(404, 'Unknown application socket')
      await app.upgrade(request, socket, head, port)
    })
  }
}
