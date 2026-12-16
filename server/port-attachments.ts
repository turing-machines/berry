import {randomBytes} from 'node:crypto'
import type {Client} from '../runtime/control/client.ts'
import {HTTPError} from './request.ts'

export type Pinned = NonNullable<Awaited<ReturnType<Client['startSession']>>['attachment']> | undefined
export type SessionGrants = Readonly<{permissions: ReadonlySet<string>; manageSessions: boolean}>
export type PortAttachOptions = Readonly<{persistent?: boolean; grants?: SessionGrants}>
export type PortRouteAuthorizer = (session: string, route: string, targetSession: string, signal: AbortSignal, grants?: SessionGrants) => Promise<boolean>

type Connect = () => Client | undefined
type Attachment = Readonly<{session: string; connect: Connect; persistent?: boolean; grants?: SessionGrants
  authorize?(route: string, targetSession: string, signal: AbortSignal): Promise<boolean>
  close(): void; claim(options: Parameters<Client['streamSessionEvents']>[1]): ReturnType<Client['streamSessionEvents']>}>

// A launcher can give a session's port stream to another process.
// The grant lives until that stream disconnects. An unclaimed grant expires.
export class PortAttachments {
  readonly #active = new Map<string, Attachment | undefined>()
  readonly #authorize: PortRouteAuthorizer | undefined
  constructor(lifetime?: AbortSignal, authorize?: PortRouteAuthorizer) {
    this.#authorize = authorize
    lifetime?.addEventListener('abort', () => {
      for (const item of [...this.#active.values()]) item?.close()
      this.#active.clear()
    }, {once: true})
  }

  async open(connect: Connect, client: Client, start: () => ReturnType<Client['startSession']>) {
    if (this.#active.size >= 1024) throw new HTTPError(429, 'Port attachment capacity reached')
    const token = 'ports.' + randomBytes(32).toString('base64url')
    // Reserve before admission. A refused handoff cannot start an unseen session.
    this.#active.set(token, undefined)
    let started: Awaited<ReturnType<Client['startSession']>>
    try {started = await start()} catch (error) {this.#active.delete(token); throw error}
    // Durable sessions park in storage while waiting for input; omit the
    // initial attachment so Client follows across suspension and reactivation.
    const pinned = started.attachment && !started.attachment.view.persist ? started.attachment : undefined
    this.#register(token, connect, client, started.sessionId, pinned, false)
    return {started, token}
  }

  attach(connect: () => Client, sessionId: string, options?: PortAttachOptions) {
    if (this.#active.size >= 1024) throw new HTTPError(429, 'Port attachment capacity reached')
    const token = 'ports.' + randomBytes(32).toString('base64url')
    this.#register(token, connect, connect(), sessionId, undefined, true, options)
    return token
  }

  close(token: string) {
    this.#active.get(token)?.close()
  }

  #register(token: string, connect: Connect, client: Client, session: string, pinned: Pinned, reopen: boolean, options?: PortAttachOptions) {
    const stop = new AbortController()
    const persistent = options?.persistent === true
    const grants = options?.grants
    let claimed = false
    const close = () => {
      if (timer) clearTimeout(timer)
      this.#active.delete(token)
      stop.abort()
      client.dispose()
    }
    const timer = persistent ? undefined : setTimeout(close, 60000).unref()
    const authorize = this.#authorize
    this.#active.set(token, {session, connect, ...(persistent && {persistent: true}), ...(grants && {grants}),
      ...(authorize && {authorize: (route, target, signal) => authorize(session, route, target, signal, grants)}),
      close, claim(claimOptions) {
        if (claimed) throw new HTTPError(409, 'Port attachment already has an observer')
        claimed = true
        if (timer) clearTimeout(timer)
        // A new process can use the grant without knowing the operator opened
        // an existing session. Start it at the last message unless it seeks.
        if (reopen && claimOptions.after === undefined && claimOptions.tail === undefined) claimOptions = {...claimOptions, tail: 1}
        return client.streamSessionEvents(session, claimOptions, stop.signal, pinned)
      }})
  }

  get(token: string) {
    if (!token.startsWith('ports.')) return
    const attachment = this.#active.get(token)
    if (!attachment) throw new HTTPError(401, 'Port attachment has expired')
    return attachment
  }
}
