import {client, RequestError, type ClientConnection, type ClientRequestMethod, type ClientRequestHandlersByMethod,
  type ClientNotificationMethod, type ClientNotificationHandlersByMethod, type InitializeResponse} from '@agentclientprotocol/sdk'
import type {ACPTransport} from './transport.ts'
import type {ACPToolBridge} from './mcp.ts'
import type {ACPSessionMetadata} from './session.ts'
import type {Json} from '../../machine/memory/value.ts'

// One native process connection. Per-call handlers are replaced only after the
// preceding result and callbacks settle; idle connections grant no operations.
export class ACPConnection {
  transport: ACPTransport
  readonly owner: string
  readonly tools: string
  readonly #app = client({name: 'Berry'})
  readonly #requests: Partial<ClientRequestHandlersByMethod> = {}
  readonly #notifications: Partial<ClientNotificationHandlersByMethod> = {}
  readonly #registered = new Set<string>()
  readonly #idle: Json[] = []
  #active = true
  #uses = 0
  #connection: ClientConnection | undefined
  initialized?: InitializeResponse
  metadata: ACPSessionMetadata = {}
  commands?: Json
  native?: string
  mcp?: ACPToolBridge
  processes: string[] = []
  prompted = false
  get active(): boolean {return this.#active}
  closing: Promise<void> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  constructor(transport: ACPTransport, owner: string, tools: string) {
    this.transport = transport; this.owner = owner; this.tools = tools
  }
  onRequest<M extends ClientRequestMethod>(method: M, handler: ClientRequestHandlersByMethod[M]): this {
    this.#requests[method] = handler
    if (!this.#registered.has(method)) {
      this.#registered.add(method)
      this.#app.onRequest(method, ((context: unknown) => {
        if (!this.#active) throw RequestError.invalidParams('No admitted native operation is active')
        return Reflect.apply(this.#requests[method]!, undefined, [context])
      }) as ClientRequestHandlersByMethod[M])
    }
    return this
  }
  onNotification<M extends ClientNotificationMethod>(method: M, handler: ClientNotificationHandlersByMethod[M]): this {
    this.#notifications[method] = handler
    if (!this.#registered.has(method)) {
      this.#registered.add(method)
      this.#app.onNotification(method, (async (context: {params: unknown}) => {
        if (this.#active) return Reflect.apply(this.#notifications[method]!, undefined, [context])
        // Late notifications are inert observations, retained by the next use.
        // Pressure retires this connection; it never starts another process.
        if (this.#idle.length >= 32 || JSON.stringify(context.params).length > 65536
          || method === 'session/update' && (context.params as {sessionId?:string}).sessionId !== this.native) {
          void this.close().catch(() => {}); return
        }
        this.#idle.push({type: method, native: context.params as Json})
        if (method === 'session/update') this.transport.notificationHandled()
      }) as ClientNotificationHandlersByMethod[M])
    }
    return this
  }
  connect(transport = this.transport): ClientConnection {
    if (transport !== this.transport) {this.transport = transport; this.#connection = undefined}
    return this.#connection ??= this.#app.connect(this.transport.stream)
  }
  begin(): readonly Json[] {
    if (this.closing || this.#connection?.signal.aborted) throw new Error('Native connection is closed')
    clearTimeout(this.#timer)
    this.transport.begin()
    return this.#idle.splice(0)
  }
  reusable(allowance: number): boolean {
    return !this.closing && !this.#connection?.signal.aborted && this.#uses < 128
      && this.transport.deadline !== null && this.transport.deadline - Date.now() > allowance
  }
  activate(): void {this.#active = true; this.#uses++}
  idle(): void {
    this.#active = false
    this.#timer = setTimeout(() => {void this.close().catch(() => {})}, 300000)
    this.#timer.unref()
  }
  close(): Promise<void> {
    return this.closing ??= (async () => {
      clearTimeout(this.#timer); this.#active = false
      this.#connection?.close()
      const results = await Promise.allSettled([this.mcp?.close(), this.transport.close()])
      const errors = results.flatMap(item => item.status === 'rejected' ? [item.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Native connection cleanup is unconfirmed')
    })()
  }
}
