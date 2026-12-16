import {assembleControl, type RuntimeOptions} from '../runtime/runtime.ts'
import type {Control} from '../runtime/control/control.ts'
import {logError, type Logger} from '../utils/log.ts'
import type {Extension, ExtensionContext} from '../adapters/extension.ts'
import {ExtensionScope} from './extension-scope.ts'

export type HostOptions = Readonly<{
  extensions: readonly Extension<unknown>[]
  // Assembly runs after facilities are available. It selects exact bindings;
  // admission, permissions, recovery and scheduling remain with the runtime.
  configure(context: ExtensionContext): RuntimeOptions
  log?: Logger
}>

// Host owns an engine and the facilities lent to it. Clients call that engine
// directly; transports attach separately and do not create another run loop.
export class Host {
  readonly runtime: Control
  readonly #extensions: ExtensionScope
  readonly #log: Logger | undefined
  #closing: Promise<void> | undefined

  private constructor(runtime: Control, extensions: ExtensionScope, log?: Logger) {
    this.runtime = runtime
    this.#extensions = extensions
    this.#log = log
  }

  static async open(options: HostOptions, signal: AbortSignal): Promise<Host> {
    const configure = options.configure, log = options.log?.scope('host')
    const extensions = new ExtensionScope(options.extensions, log)
    const operation = log?.start('host.open')
    let owner: ExtensionScope | Host | undefined
    try {
      await extensions.open(signal)
      owner = extensions
      signal.throwIfAborted()
      const runtime = configure({get: extensions.get.bind(extensions)})
      signal.throwIfAborted()
      const host = new Host(assembleControl(runtime), extensions, log)
      owner = host
      signal.throwIfAborted()
      operation?.end('info', {outcome: 'completed'})
      signal.throwIfAborted()
      return host
    } catch (error) {
      operation?.end('error', {outcome: signal.aborted ? 'cancelled' : 'failed', ...logError(error)})
      try {await owner?.close()}
      catch (cleanup) {throw new AggregateError([error, cleanup], 'Host construction and release failed')}
      throw error
    }
  }

  close(): Promise<void> {
    // Publish ownership before cancellation or diagnostics can reenter close.
    if (this.#closing) return this.#closing
    const closed = Promise.withResolvers<void>()
    this.#closing = closed.promise
    const stopping = this.runtime.close()
    void Promise.resolve().then(async () => {
      const operation = this.#log?.start('host.close')
      const released = this.runtime.whenReleased().then(() => this.#extensions.close())
      void released.catch(error => this.#log?.emit('error', 'host.facilities.release.failed', () => logError(error)))
      try {
        await stopping
        if (!this.runtime.idle) throw new Error('Runtime resource release is unconfirmed')
        await released
        operation?.end('info', {outcome: 'completed'})
      } catch (error) {
        operation?.end('error', {outcome: 'unknown', ...logError(error)})
        throw error
      }
    }).then(closed.resolve, closed.reject)
    return this.#closing
  }
}
