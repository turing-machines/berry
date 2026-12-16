import {createServer, createConnection} from 'node:net'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import type {Computer} from '../adapters/computer/computer.ts'
import type {PackageDirectory} from '../adapters/files/archive.ts'
import {forwardHttp, type ApplicationHandler} from '../server/http-forward.ts'
import {staticFiles} from '../server/static-files.ts'
import type {UpgradeHandler} from '../server/listener.ts'
import {HTTPError} from '../server/request.ts'
import {interrupted} from '../utils/promise.ts'
import type {Logger} from '../utils/log.ts'

export type Presentation = Readonly<{command?: readonly string[]; readyPath?: string}>
type Handlers = {handle: ApplicationHandler; upgrade?: UpgradeHandler}

// One ready target owns its upstream and borrowed requests. Retiring a target
// stops new borrows at the route swap; existing HTTP and upgrade borrows drain.
export class AppVersion {
  readonly #owned = new AsyncDisposableStack()
  readonly #ended = new AbortController()
  readonly #idle = Promise.withResolvers<void>()
  #handlers!: Handlers
  #uses = 0
  #closing?: Promise<void>

  static async open(web: Presentation, directory: PackageDirectory, computer: Computer,
    access: Readonly<Record<string, string>>, signal: AbortSignal, log?: Logger) {
    const version = new AppVersion()
    try {
      const stop = AbortSignal.any([signal, version.#ended.signal, AbortSignal.timeout(60000)])
      version.#handlers = web.command ? await version.#process(web.command, web.readyPath, directory, computer, access, stop, log)
        : {handle: staticFiles(path => directory.openFile(path))}
      stop.throwIfAborted()
      return version
    } catch (error) {await version.close(); throw error}
  }

  async #process(command: readonly string[], readyPath: string | undefined, files: PackageDirectory, computer: Computer,
    access: Readonly<Record<string, string>>, signal: AbortSignal, _log?: Logger) {
    const host = '127.0.0.1', reservation = createServer()
    reservation.listen(0, host)
    let port: number
    try {
      await once(reservation, 'listening', {signal})
      port = (reservation.address() as {port: number}).port
    } finally {await new Promise<void>(resolve => reservation.close(() => resolve()))}
    signal.throwIfAborted()
    const environment = Object.entries({...access, PORT: String(port), HOST: host}).map(([name, value]) => ({name, value}))
    const child = await computer.start({command: command[0]!, args: command.slice(1), cwd: files.rootDir,
      timeout: null, bytes: 32768, onOutputLimit: 'truncate'}, environment, undefined, signal)
    this.#owned.defer(() => child.stop())
    void child.done.then(() => this.#ended.abort(new Error('App process exited (' + child.status.exitCode + ')')), error => this.#ended.abort(error))
    await interrupted(child.ready, signal)
    for (;;) {
      signal.throwIfAborted()
      if (readyPath) {
        try {
          const reply = await fetch('http://' + host + ':' + port + readyPath, {signal, redirect: 'manual'})
          await reply.body?.cancel()
          if (reply.ok) break
        } catch (error) {if (!(error instanceof TypeError)) throw error}
      } else {
        const socket = createConnection({host, port})
        try {await once(socket, 'connect', {signal}); break}
        catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error}
        finally {socket.destroy()}
      }
      await delay(50, undefined, {signal})
    }
    return forwardHttp({host, port})
  }

  get signal() {return this.#ended.signal}

  async serve(work: (target: Handlers) => Promise<void>) {
    if (this.#closing || this.signal.aborted) throw new HTTPError(503, 'App is unavailable')
    this.#uses++
    try {await work(this.#handlers)}
    finally {if (!--this.#uses && this.#closing) this.#idle.resolve()}
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      if (this.#uses) await interrupted(this.#idle.promise, AbortSignal.timeout(30000)).catch(() => {})
      try {await this.#owned.disposeAsync()} finally {this.#ended.abort()}
    })()
  }
}
