import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import {Feed} from './feed.ts'
import {packageTarget, targetPlatform} from './release.ts'
import {isLink} from './package.ts'

// A Computer may live elsewhere. Lend only the selected package
// over its existing reverse port, never a host path or repository credentials.
export class PackageTransfer {
  readonly #feed: () => Promise<Feed>
  readonly #id: string
  readonly #compatibility: string
  readonly #signal: AbortSignal
  readonly #stop = new AbortController()
  readonly #pending = new Set<Promise<void>>()
  readonly #token = randomBytes(32).toString('base64url')
  // This private transfer already has one bounded lifetime. Closing an idle
  // connection between chunks races the Computer's next read through a tunnel.
  readonly #server = createServer({keepAliveTimeout: 0}, (request, response) => {
    const stopped = new AbortController()
    response.once('close', () => stopped.abort())
    const serving = this.#serve(request, response, AbortSignal.any([this.#signal, stopped.signal])).catch(error => {
      if (response.destroyed) return
      if (response.headersSent) response.destroy()
      else response.writeHead(503, {'Content-Type': 'text/plain'}).end(error instanceof Error ? error.message : 'Package transfer failed')
    }).finally(() => this.#pending.delete(serving))
    this.#pending.add(serving)
  })
  #selected: Promise<{request: string; release?: {header: string; manifest: Buffer; chunks: ReadonlySet<string>; feed: Feed}}> | undefined
  constructor(feed: () => Promise<Feed>, id: string, compatibility: string, signal: AbortSignal) {
    this.#feed = feed; this.#id = id; this.#compatibility = compatibility
    this.#signal = AbortSignal.any([signal, this.#stop.signal])
  }
  get path() {return '/' + this.#token + '/'}
  async open(): Promise<number> {
    const ready = once(this.#server, 'listening', {signal: this.#signal})
    this.#server.listen({host: '127.0.0.1', port: 0, signal: this.#signal})
    await ready
    return (this.#server.address() as {port: number}).port
  }
  async #serve(request: IncomingMessage, response: ServerResponse, signal: AbortSignal): Promise<void> {
    response.setHeader('Cache-Control', 'no-store')
    if (request.method !== 'GET' || !request.url?.startsWith(this.path)) {response.writeHead(404).end(); return}
    signal.throwIfAborted()
    const path = request.url.slice(this.path.length)
    const selected = /^package\/(win32|darwin|linux)-(x64|arm64)\/(0|[1-9]\d*)$/.exec(path)
    if (selected) {
      const target = packageTarget(selected[1]!, selected[2]!)
      const result = await (this.#selected ??= (async () => {
        const feed = await this.#feed()
        const pkg = await feed.latest(this.#id, target, Number(selected[3]), this.#signal, this.#compatibility)
        if (!pkg) return {request: path}
        const {manifest, bytes} = await feed.manifest(pkg.identity, targetPlatform(target), this.#signal)
        const chunks = new Set<string>()
        let executable = -1
        for (let index = 0; index < manifest.entries.length; index++) {
          const entry = manifest.entries[index]!
          if (isLink(entry)) continue
          if (entry.path === pkg.command) executable = index
          for (const [name] of entry.chunks) chunks.add(name)
        }
        if (executable < 0) throw new Error('Package executable is absent from its package')
        // The body is the exact blob named by the release. Its entry index keeps
        // arbitrary executable paths out of HTTP headers.
        const header = JSON.stringify({identity: pkg.identity, build: pkg.build, compatibility: pkg.compatibility, executable})
        return {request: path, release: {header, manifest: bytes, chunks, feed}}
      })())
      if (path !== result.request) {response.writeHead(403).end(); return}
      if (!result.release) {response.writeHead(204).end(); return}
      response.writeHead(200, {'Content-Type': 'application/json', 'Berry-Package': result.release.header}).end(result.release.manifest)
      return
    }
    const chunk = /^chunks\/([a-f0-9]{64})$/.exec(path)
    const held = (await this.#selected)?.release
    if (!chunk || !held?.chunks.has(chunk[1]!)) {response.writeHead(404).end(); return}
    const bytes = await held.feed.chunk(chunk[1]!, signal)
    response.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length}).end(bytes)
  }
  async close(): Promise<void> {
    this.#stop.abort()
    this.#server.closeAllConnections()
    await new Promise<void>((resolve, reject) => this.#server.close(error => {
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error)
      else resolve()
    })).finally(() => Promise.allSettled(this.#pending))
  }
}
