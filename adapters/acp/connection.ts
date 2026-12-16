import {client, PROTOCOL_VERSION, RequestError, type ClientCapabilities, type CreateElicitationRequest, type CreateElicitationResponse, type ContentBlock, type InitializeResponse,
  type ListSessionsResponse, type RequestPermissionRequest, type RequestPermissionResponse, type SessionNotification} from '@agentclientprotocol/sdk'
import type {ProcessHandle} from '../process/contract.ts'
import {interrupted} from '../../utils/promise.ts'
import {ACPTransport} from './transport.ts'

export type ACPInteraction = Readonly<{
  update(params: SessionNotification): Promise<void>
  permission?(params: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse>
  elicit?(params: CreateElicitationRequest, method: string | undefined, signal: AbortSignal): Promise<CreateElicitationResponse>
}>

// A failed stop retains the exact physical obligation for release/recovery.
export class ACPReleaseUnconfirmed extends Error {
  readonly owner: string
  constructor(owner: string, cause: unknown) {super('ACP physical process release is unconfirmed', {cause}); this.owner = owner}
}

// The initialized SDK client owns one physical process. Its input and output
// capabilities are borrowed only for the duration of the admitted operation.
export class ACPConnection {
  readonly owner: string
  readonly #released: () => void
  readonly #transport: ACPTransport
  readonly #client
  readonly initialized: Promise<InitializeResponse>
  #interaction: ACPInteraction | undefined
  #native: string | undefined
  #opening = false
  #buffer: SessionNotification[] = []
  #delivery = Promise.resolve()
  #errors: PromiseWithResolvers<never> | undefined
  #closing: Promise<void> | undefined

  constructor(owner: string, process: ProcessHandle, lifetime: AbortSignal, capabilities: ClientCapabilities, released: () => void) {
    this.owner = owner
    this.#released = released
    const transport = this.#transport = new ACPTransport(process, lifetime,
      {frameBytes: 4 * 1048576, outputBytes: 4 * 1048576, totalBytes: 64 * 1048576, frames: 100000}, true)
    const app = client({name: 'Berry'})
      .onRequest('session/request_permission', async ({params, signal}) =>
        await this.#interaction?.permission?.(params, signal) ?? {outcome: {outcome: 'cancelled'}})
      .onRequest('elicitation/create', async ({params, signal}) => {
        if (!this.#interaction?.elicit) throw RequestError.invalidParams('No active ACP interaction')
        const original = !('sessionId' in params) && ('requestId' in params) && (typeof params.requestId === 'number' || typeof params.requestId === 'string')
          ? transport.pendingRequest(params.requestId) : undefined
        return this.#interaction.elicit(params, original, signal)
      })
      .onNotification('session/update', async ({params}) => {
        try {
          if (this.#native !== undefined && params.sessionId !== this.#native)
            throw new Error('The ACP update belongs to another native session')
          if (this.#native && this.#interaction) await this.#emit(this.#interaction, params)
          else {
            // A peer may announce commands before session/new answers, or
            // finish reporting after a turn. Until authority is established
            // and an original caller is listening, these values stay private.
            if ((!this.#native && !this.#opening) || this.#buffer.length >= 32 || Buffer.byteLength(JSON.stringify(params)) > 65536)
              throw new Error('Unexpected or oversized pending ACP update')
            this.#buffer.push(params)
          }
        } catch (error) {
          this.#errors?.reject(error)
          void this.close().catch(() => {})
        }
        finally {transport.notificationHandled()}
      })
    this.#client = app.connect(transport.stream)
    this.initialized = this.#client.agent.request('initialize', {protocolVersion: PROTOCOL_VERSION,
      clientInfo: {name: 'Berry', version: '1'}, clientCapabilities: capabilities}).then(result => {
      if (result.protocolVersion !== PROTOCOL_VERSION) throw new Error('ACP peer did not negotiate the required protocol')
      return result
    })
    void this.initialized.catch(() => {})
  }

  get available() {return !this.#closing && !this.#client.signal.aborted}
  async list(cwd: string, cursor: string | undefined, signal: AbortSignal): Promise<ListSessionsResponse | null> {
    const initialized = await interrupted(this.initialized, signal)
    if (!initialized.agentCapabilities?.sessionCapabilities?.list) return null
    return interrupted(this.#client.agent.request('session/list', {cwd, ...(cursor !== undefined && {cursor})}), signal)
  }
  #emit(interaction: ACPInteraction, params: SessionNotification) {
    return this.#delivery = this.#delivery.then(() => interaction.update(params))
  }
  async #flush() {
    const interaction = this.#interaction
    if (!interaction || !this.#native) return
    if (this.#buffer.some(frame => frame.sessionId !== this.#native)) throw new Error('An ACP setup update belongs to another native session')
    for (const frame of this.#buffer.splice(0)) this.#emit(interaction, frame)
    await this.#delivery
  }
  async confirm(sessionId: string) {
    if (!this.available) throw new Error('The original ACP process ended before its session was confirmed')
    this.#native = sessionId
    this.#opening = false
    await this.#flush()
  }
  async use<T>(interaction: ACPInteraction, body: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (!this.available || this.#interaction) throw new Error('The selected ACP process is closed or busy')
    signal.throwIfAborted()
    this.#interaction = interaction
    const failure = this.#errors = Promise.withResolvers<never>()
    this.#transport.begin()
    try {
      const work = this.#flush().then(() => {signal.throwIfAborted(); return body()})
      return await interrupted(Promise.race([work, failure.promise]), signal)
    }
    finally {this.#interaction = undefined; this.#errors = undefined}
  }
  newSession(cwd: string) {
    this.#opening = true
    return this.#client.agent.request('session/new', {cwd, mcpServers: []})
  }
  async restore(sessionId: string, cwd: string, replay: boolean) {
    await this.confirm(sessionId)
    const caps = (await this.initialized).agentCapabilities
    if (!replay && caps?.sessionCapabilities?.resume)
      return this.#client.agent.request('session/resume', {sessionId, cwd, mcpServers: []})
    if (!caps?.loadSession) throw new Error('The selected ACP peer cannot load this original session')
    return this.#client.agent.request('session/load', {sessionId, cwd, mcpServers: []})
  }
  async setup<T>(request: () => Promise<T>, authorize: (methods: InitializeResponse['authMethods']) => Promise<string | null>) {
    const initialized = await this.initialized
    try {return await request()} catch (error) {
      // Only an explicit setup refusal permits sign-in. A missing response
      // cannot authorize repeating session creation or an external prompt.
      if (!(error instanceof RequestError) || error.code !== -32000) throw error
      const methodId = await authorize(initialized.authMethods)
      if (!methodId || !initialized.authMethods?.some(method => method.id === methodId)) throw error
      await this.#client.agent.request('authenticate', {methodId})
      return request()
    }
  }
  prompt(sessionId: string, prompt: ContentBlock[]) {return this.#client.agent.request('session/prompt', {sessionId, prompt})}
  cancel(sessionId: string) {return this.#client.agent.notify('session/cancel', {sessionId})}
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      this.#client.close()
      try {await this.#transport.close()} catch (cause) {throw new ACPReleaseUnconfirmed(this.owner, cause)}
      this.#released()
    })()
  }
}
