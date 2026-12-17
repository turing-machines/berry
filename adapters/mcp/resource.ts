import {MCPClient} from './client.ts'
import {randomUUID} from 'node:crypto'
import {AsyncLocalStorage} from 'node:async_hooks'
import {setTimeout as delay} from 'node:timers/promises'
import {StreamableHTTPClientTransport, ProtocolError, SdkHttpError, type Tool as MCPTool, type Task} from '@modelcontextprotocol/client'
import {retryAfter} from '../http/retry-after.ts'
import {transportCode} from '../http/transport-code.ts'
import {CallToolResultSchema, CreateTaskResultSchema, GetTaskResultSchema, ResultSchema, TaskSchema} from '@modelcontextprotocol/core'
import {capture, encode, type Value} from '../../runtime/memory/value.ts'
import {Content} from '../../runtime/memory/content.ts'
import {Resource} from '../resource.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {documentValidator} from '../../utils/schema-document.ts'
import {interrupted} from '../../utils/promise.ts'
import {isObject} from '../../utils/object.ts'
import {SecretGuard} from '../secrets/environment.ts'
import type {ProcessHandle} from '../process/contract.ts'
import {ProcessTransport} from './transport.ts'
import {mcpConfiguration, mcpOperations, type MCPConfiguration} from './configuration.ts'

export type MCPAccess = Readonly<{scope: string; onDemand?: true; scopedContext?: true; reconnect?: boolean; fetch?: typeof fetch;
  callSetupMs?: number
  secret?(name: string, destination: string, signal: AbortSignal): Promise<{value: string; version: string}>
  stdio?(signal: AbortSignal, environment: Readonly<Record<string, string>>): Promise<ProcessHandle>
  // The transport may use or report rejection of its selected grant.
  authorization?: Readonly<{
    use(signal: AbortSignal, expectedGrant?: string): Promise<{token: string; grant: string}>
    rejected(grant: string, token: string, signal: AbortSignal): Promise<void>
  }>}>
export type MCPSelection = Readonly<{tool: MCPTool; contract: string}>
export type MCPReply = Outcome | Readonly<{task: Task}>
type Target = Readonly<{contract: string}>

function modelVisible(tool: MCPTool): boolean {
  const ui = tool._meta?.ui
  if (!isObject(ui) || ui.visibility === undefined) return true
  return Array.isArray(ui.visibility) && ui.visibility.every(value => value === 'model' || value === 'app') && ui.visibility.includes('model')
}
// A credential or scope failure observed before the transport sends any bytes.
class DispatchRefusal extends Error {}
class AccessFailure extends Error {
  readonly retryAfterMs: number | null
  readonly status: number | undefined
  readonly reset: boolean
  constructor(reason: string, status?: number, retryAfterMs: number | null = null, reset = false) {
    super(reason)
    this.status = status
    this.retryAfterMs = retryAfterMs
    this.reset = reset
  }
}

const failed = (error: string): Outcome => ({status: 'failed', value: {error: error.slice(0, 2048)}})
// A transport observation explains a missing receipt without deciding whether
// the operation took effect. Only local diagnostics cross this boundary.
function unknown(message: string, cause?: unknown, taskId?: string): Outcome {
  const status = cause instanceof AccessFailure || cause instanceof SdkHttpError ? cause.status : undefined
  const delay = cause instanceof AccessFailure ? cause.retryAfterMs : null
  const reason = cause instanceof AccessFailure ? cause.message : status ? 'HTTP ' + status
    : cause instanceof DOMException && ['AbortError', 'TimeoutError'].includes(cause.name) ? cause.name : undefined
  return {status: 'unknown', value: {error: reason ? message + ' (' + reason + ')' : message,
    ...(status !== undefined && {status}), ...(delay !== null && Number.isSafeInteger(delay) && {retryAfterMs: delay}),
    ...(taskId !== undefined && {taskId})}}
}

// One scoped SDK connection owns negotiation, credentials, catalog observation
// and its transport. Remote effects and accepted task receipts belong to the
// original Call. Closing the connection never restarts a tool or a service.
export class MCPConnection extends Resource {
  readonly interfaces = Object.freeze(mcpOperations.map(name => Object.freeze({name, version: 1})))
  readonly configuration: MCPConfiguration
  readonly #access: Omit<MCPAccess, 'scope'>
  readonly #incarnation = randomUUID()
  readonly #client = new MCPClient({name: 'berry', version: '1'}, {capabilities: {}, versionNegotiation: {mode: 'auto'}, inputRequired: {autoFulfill: false}, listMaxPages: 32})
  readonly #credentials = new Map<string, string>()
  #httpTransport: StreamableHTTPClientTransport | undefined
  #transport: {close(): Promise<void>} | undefined
  readonly #requests = new AsyncLocalStorage<AbortSignal>()
  #snapshot: {expires: number; reusableUntil: number; selections: readonly MCPSelection[]} | undefined
  #discovering: Promise<readonly MCPSelection[]> | undefined
  #refreshing: Promise<void> | undefined
  #refreshTimer: ReturnType<typeof setTimeout> | undefined
  #watching: Promise<void> | undefined
  #grant: string | undefined
  #revision = 0
  #connected = false
  #closed = false
  #opening: Promise<this> | undefined
  #closing: Promise<void> | undefined
  readonly #lifetime = new AbortController()
  constructor(configuration: MCPConfiguration, access: MCPAccess) {
    if (!access.scope || access.scope.length > 4096) throw new Error('MCP needs an exact access scope')
    const server = mcpConfiguration(configuration, true)
    super({package: 'mcp', id: server.id, identity: new Content({configuration: server, scope: access.scope}, 1048576).ref})
    this.configuration = server
    const {scope: _scope, ...transport} = access
    this.#access = Object.freeze(transport)
    this.#client.setNotificationHandler('notifications/tools/list_changed', () => {this.invalidate(); this.#refresh()})
    this.#client.onclose = () => {this.#connected = false; this.#closed = true; this.invalidate(); this.#lifetime.abort()}
  }
  prepare(signal: AbortSignal) {return this.#access.onDemand ? undefined : this.open(signal)}
  get connected(): boolean {return this.#connected && !this.#closed}
  get scopedContext(): boolean {return this.#access.scopedContext === true}
  async releaseScope(prefix: string): Promise<void> {
    if (!this.#access.scopedContext || !this.connected) return
    await this.#client.notification({method: 'notifications/berry/release', params: {prefix}}).catch(() => {})
  }
  invalidate(): void {this.#revision++; this.#snapshot = undefined; clearTimeout(this.#refreshTimer); this.#refreshTimer = undefined}
  get observed(): readonly MCPSelection[] | undefined {
    return this.connected && this.#snapshot && this.#snapshot.expires > performance.now() ? this.#snapshot.selections : undefined
  }

  async #authorize(capture = false, signal = this.#lifetime.signal) {
    const server = this.configuration, environment = server.transport === 'stdio' ? server.environment : server.headers
    const destination = server.transport === 'stdio' ? 'process' : 'mcp:' + new URL(server.url).href
    let oauthToken: string | undefined
    if (server.transport === 'http' && server.authorization) {
      if (!this.#access.authorization) throw new Error('OAuth access is unavailable; connect this resource in package settings')
      const access = await interrupted(this.#access.authorization.use(signal, capture ? undefined : this.#grant), signal)
      if (capture) this.#grant = access.grant
      else if (access.grant !== this.#grant) throw new Error('Selected MCP grant changed before dispatch')
      oauthToken = access.token
    }
    const variables: Record<string, string> = Object.create(null), secrets: string[] = []
    for (const entry of environment ?? []) {
      if (entry.secret === undefined) {variables[entry.name] = entry.value!; continue}
      if (!this.#access.secret) throw new Error('MCP credential access is unavailable')
      const selected = await interrupted(this.#access.secret(entry.secret, destination, signal), signal)
      variables[entry.name] = selected.value; secrets.push(selected.value)
      if (capture) this.#credentials.set(entry.secret, selected.version)
      else if (this.#credentials.get(entry.secret) !== selected.version) throw new Error('Selected MCP credential changed; disconnect and explicitly discover a new connection before dispatch')
    }
    if (oauthToken) {variables.authorization = 'Bearer ' + oauthToken; secrets.push(oauthToken)}
    // MCP streams carry JSON text. A quoted or escaped credential must also
    // be withheld in its on-wire spelling before the SDK parses that text.
    return {variables, secrets: secrets.flatMap(value => [value, JSON.stringify(value).slice(1, -1)]), oauthToken}
  }
  open(signal: AbortSignal): Promise<this> {
    if (this.#closed) return Promise.reject(new Error('MCP connection is closed; create an explicit new connection'))
    if (this.#opening) return interrupted(this.#opening, signal)
    return this.#opening = this.#open(signal).catch(error => {
      this.#closed = true
      this.#lifetime.abort()
      throw error
    })
  }
  async #open(signal: AbortSignal): Promise<this> {
    signal = AbortSignal.any([signal, this.#lifetime.signal, AbortSignal.timeout(15000)])
    signal.throwIfAborted()
    const server = this.configuration
    if (server.transport === 'stdio' && !this.#access.stdio) throw new Error('MCP stdio requires the configured process supplier')
    const {variables, secrets} = await this.#authorize(true, signal)
    const transport = this.#transport = server.transport === 'stdio' ? new ProcessTransport(stop => this.#access.stdio!(stop, variables), secrets)
      : this.#httpTransport = new StreamableHTTPClientTransport(new URL(server.url), {reconnectionOptions: {maxRetries: 3, initialReconnectionDelay: 1000, maxReconnectionDelay: 30000, reconnectionDelayGrowFactor: 2},
        fetch: (url, init) => this.#http(server, url, init)})
    // SDK connect waits for Transport.start before its first timed request.
    // Carry opening cancellation to that actual acquisition, then detach it:
    // a successfully opened use must outlive the opening request's deadline.
    const cancel = () => {void transport.close().catch(() => {})}
    signal.addEventListener('abort', cancel, {once: true})
    if (signal.aborted) cancel()
    try {
      await this.#requests.run(signal, () => this.#client.connect(transport, {signal, timeout: 15000, maxTotalTimeout: 15000}))
      await this.#authorize(false, signal)
      signal.throwIfAborted()
      if (this.#closed) throw new Error('MCP transport closed during initialization')
      this.#connected = true
      if (this.#client.getProtocolEra() === 'modern' && this.#client.getServerCapabilities()?.tools?.listChanged) this.#watching = this.#watch()
      return this
    } catch (error) {
      this.#closed = true
      const cleanup = await Promise.allSettled([this.#client.close(), transport.close()])
      const failures = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError([error, ...failures], 'MCP opening failed and transport cleanup is unconfirmed')
      throw error
    } finally {signal.removeEventListener('abort', cancel)}
  }

  async discover(signal: AbortSignal): Promise<readonly MCPSelection[]> {
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    if (this.#access.onDemand && !this.connected) await interrupted(this.open(this.#lifetime.signal), signal)
    if (!this.connected) throw new Error('MCP connection is not open; no discovery was dispatched')
    await this.#authorize(false, signal)
    signal.throwIfAborted()
    if (this.#snapshot && this.#snapshot.reusableUntil > performance.now()) return this.#snapshot.selections
    // Discovery belongs to the connection. One cancelled reader cannot cancel a
    // peer's initialization. Every reader still has its own bounded admission.
    const discovery = this.#discovering ??= this.#discover().finally(() => {this.#discovering = undefined})
    return interrupted(discovery, signal)
  }
  async #discover(): Promise<readonly MCPSelection[]> {
    const signal = AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(30000)])
    const server = this.configuration, revision = this.#revision
    // The SDK owns pagination and modern x-mcp-header exclusion. Bypass its
    // response cache: this exact connection already owns the observed catalog.
    let result
    for (let attempt = 0; ; attempt++) {
      try {
        result = await this.#requests.run(signal, () => this.#client.listTools(undefined, {cacheMode: 'bypass', signal, timeout: 15000, maxTotalTimeout: 15000}))
        break
      } catch (error) {
        // Only discovery can retry. The original deadline and grant still
        // govern every attempt, including a peer-supplied Retry-After.
        if (!(error instanceof AccessFailure) || error.reset || (error.retryAfterMs ?? 0) > 2147483647 || attempt >= 2) throw error
        await delay(error.retryAfterMs ?? 0, undefined, {signal})
        await this.#authorize(false, signal)
      }
    }
    const tools = result.tools, ttl = typeof result.ttlMs === 'number' ? Math.min(60000, Math.max(0, result.ttlMs)) : 60000
    if (tools.length > 1024) throw new Error('MCP catalog exceeds its bounded discovery allowance (1024 Tools, 32 pages)')
    if (revision !== this.#revision || new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error('MCP catalog changed during discovery or repeats a Tool name')
    tools.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const observations = capture(tools, 1048576) as readonly MCPTool[]
    const authority = new Content({resource: this.reference,
      connection: this.#access.reconnect ? server.transport === 'http' ? this.#httpTransport?.sessionId ?? null : null : this.#incarnation,
      implementation: this.#client.getServerVersion() ?? null, grant: this.#grant ?? null, credentials: [...this.#credentials]}, 1048576).ref
    const selections = Object.freeze(observations.filter(tool => this.#allowed(tool.name) && modelVisible(tool)).map(tool => Object.freeze({
      tool, contract: new Content({authority, tool}, 1048576).ref,
    })))
    const now = performance.now()
    // Notifications invalidate immediately. Elapsed-time bounds also cover
    // peers without notifications, independently of wall-clock corrections.
    // A native selection retains an observed contract for at most one minute.
    // Dispatch may reuse that response only within the peer's shorter TTL;
    // ttlMs=0 therefore revalidates every call without hiding all selections.
    // This owner never shares a response across connections or credentials,
    // including responses marked public by a peer.
    this.#snapshot = {expires: now + 60000, reusableUntil: now + ttl, selections}
    this.#scheduleRefresh()
    return selections
  }

  async #watch(): Promise<void> {
    let backoff = 1000
    while (this.connected) {
      try {
        const subscription = await this.#client.listen({toolsListChanged: true}, {signal: this.#lifetime.signal, timeout: 15000})
        backoff = 1000
        await subscription.closed
      } catch { /* A failed observation never repeats a Tool call. */ }
      if (!this.connected) return
      this.invalidate(); this.#refresh()
      try {await delay(backoff, undefined, {signal: this.#lifetime.signal})} catch {return}
      backoff = Math.min(30000, backoff * 2)
    }
  }

  #scheduleRefresh(): void {
    clearTimeout(this.#refreshTimer)
    if (!this.connected) return
    // Discovery belongs to this live connection, never to local model reads.
    // One finite refresh also covers stateless peers without notifications.
    this.#refreshTimer = setTimeout(() => {this.invalidate(); this.#refresh()}, 60000)
    this.#refreshTimer.unref()
  }

  #refresh(): void {
    if (this.#refreshing || this.#closed) return
    this.#refreshing = (async () => {
      await this.#discovering?.catch(() => {})
      // Coalesce notifications and bound a peer that changes during every list.
      for (let attempt = 0; attempt < 3 && this.connected && !this.#snapshot; attempt++) {
        try {await this.discover(this.#lifetime.signal)} catch {if (attempt === 2) return}
      }
    })().finally(() => {
      this.#refreshing = undefined
      if (!this.#snapshot) this.#scheduleRefresh()
    })
  }

  async #selected(target: Target, signal: AbortSignal) {
    const selections = await this.discover(signal), match = selections.find(item => item.contract === target.contract)
    if (!match) throw new Error('MCP tool, access or selected contract changed')
    const validate = match.tool.outputSchema ? documentValidator(encode(match.tool.outputSchema as Value)) : undefined
    await this.#authorize(false, signal)
    signal.throwIfAborted()
    if (!this.observed?.some(selection => selection.contract === match.contract)) throw new Error('MCP tool changed before dispatch')
    return {tool: match.tool, validate}
  }

  async call(input: Target & Readonly<{arguments: Value; scope?: string}>, signal: AbortSignal): Promise<MCPReply> {
    const timeout = 60000 + (this.#access.callSetupMs ?? 0)
    signal = AbortSignal.any([signal, this.#lifetime.signal, AbortSignal.timeout(timeout)])
    let selected: MCPTool
    let validate: ReturnType<typeof documentValidator> | undefined
    let args: Record<string, Value>
    try {
      const match = await this.#selected(input, signal)
      selected = match.tool
      validate = match.validate
      const inputSchema = documentValidator(encode(selected.inputSchema as Value))
      const original = capture(input.arguments, 1048576)
      const {value, error} = inputSchema.read(original)
      if (error) throw new Error('Invalid MCP input: ' + error)
      if (!isObject(value)) throw new Error('MCP arguments must be an object')
      args = (value === original ? value : capture(value, 1048576)) as Record<string, Value>
    } catch (error) {return failed(error instanceof Error ? error.message : 'MCP tool refused before dispatch')}

    const tasks = selected.execution?.taskSupport !== undefined && selected.execution.taskSupport !== 'forbidden'
      && !!this.#client.getServerCapabilities()?.tasks?.requests?.tools?.call
    if (selected.execution?.taskSupport === 'required' && !tasks) return failed('The peer has not negotiated this required MCP task')
    // The exact SDK definition pins parameter headers and disables its catalog
    // replacement retry. Inspect output manually to preserve a returned reply
    // even when its structured data fails the selected output schema.
    const {outputSchema: _, ...toolDefinition} = selected
    try {
      const reply = await this.#requests.run(signal, () => this.#client.callTool({name: selected.name, arguments: args,
        ...(this.#access.scopedContext && input.scope && {_meta: {berryScope: input.scope}}),
        ...(tasks ? {task: {}} : {})}, {toolDefinition, signal, timeout, maxTotalTimeout: timeout, allowInputRequired: true}))
      if (tasks) {
        const receipt = CreateTaskResultSchema.safeParse(reply)
        if (receipt.success) return {task: receipt.data.task}
        if ('task' in reply || !Array.isArray(reply.content)) return unknown('The requested MCP task receipt was not confirmed')
      }
      return this.#result(reply, validate)
    } catch (error) {
      if (error instanceof DispatchRefusal) return failed(error.message)
      if (error instanceof ProtocolError) return failed('MCP protocol error ' + error.code + ': ' + error.message)
      return unknown('MCP reply was not obtained after dispatch; effects may have occurred', error)
    }
  }

  // This observation cannot call tools/call. Control decides when to wake
  // again and retains the original receipt on its own durable continuation.
  async task(input: Target & Readonly<{task: Task}>, signal: AbortSignal): Promise<MCPReply> {
    signal = AbortSignal.any([signal, this.#lifetime.signal, AbortSignal.timeout(60000)])
    const options = {signal, timeout: 60000, maxTotalTimeout: 60000}
    const uncertain = (message: string, cause?: unknown) => unknown(message, cause, input.task.taskId)
    try {
      const {validate} = await this.#selected(input, signal)
      const receipt = input.task
      if (!TaskSchema.safeParse(receipt).success) return uncertain('The retained MCP task receipt is invalid')
      const next = await this.#requests.run(signal, () => this.#client.request({method: 'tasks/get', params: {taskId: receipt.taskId}}, GetTaskResultSchema, options))
      if (next.taskId !== receipt.taskId || next.createdAt !== receipt.createdAt) return uncertain('The peer returned a different MCP task identity')
      if (next.status === 'input_required') return uncertain('The original MCP task still requires interactive input')
      if (next.status === 'working') return {task: TaskSchema.parse(next)}
      let reply
      try {
        reply = await this.#requests.run(signal, () => this.#client.request({method: 'tasks/result', params: {taskId: receipt.taskId}}, ResultSchema, options))
      } catch (error) {
        if (error instanceof ProtocolError && (next.status === 'failed' || next.status === 'cancelled'))
          return {status: next.status, value: {error: ('MCP protocol error ' + error.code + ': ' + error.message).slice(0, 2048)}}
        throw error
      }
      const related = reply._meta?.['io.modelcontextprotocol/related-task']
      if (related !== undefined && (!isObject(related) || related.taskId !== receipt.taskId)) return uncertain('MCP result names another task')
      const outcome = this.#result(reply, validate)
      return next.status === 'completed' ? outcome : {...outcome, status: next.status === 'cancelled' ? 'cancelled' : 'failed'}
    } catch (error) {return uncertain('The original MCP task outcome was not confirmed', error)}
  }

  #result(reply: unknown, validate: ReturnType<typeof documentValidator> | undefined): Outcome {
    if (isObject(reply) && reply.resultType === 'input_required') return failed('The peer requested interactive input; no continuation or Tool replay was sent')
    const parsed = CallToolResultSchema.safeParse(reply)
    if (!parsed.success) return failed('The original MCP reply is malformed')
    const {content, structuredContent, isError} = parsed.data
    const blocks = content.map(block => {
      const {_meta, ...visible} = block
      if (visible.type !== 'resource' || !isObject(visible.resource)) return visible
      const {_meta: _private, ...resource} = visible.resource
      return {...visible, resource}
    })
    const message = !isError && validate?.(structuredContent)
    const value = capture({content: blocks, ...(structuredContent !== undefined && {structuredContent}), ...(isError !== undefined && {isError}),
      ...(message && {message})}, 4 << 20)
    return {status: isError || message ? 'failed' : 'completed', value}
  }
  #allowed(name: string) {return this.configuration.tools.includes('*') || this.configuration.tools.includes(name)}

  async #http(server: Extract<MCPConfiguration, {transport: 'http'}>, url: string | URL, init?: RequestInit): Promise<Response> {
    const target = new URL(server.url)
    if (new URL(url).href !== target.href) throw new Error('MCP request leaves its configured endpoint')
    const headers = new Headers(init?.headers)
    // The SDK owns JSON-RPC correlation, while this async scope carries each
    // HTTP request's cancellation. Cancellation notifications must still send.
    const message = init?.method === 'POST' && typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    const observation = (init?.method ?? 'GET') === 'GET' || message?.method === 'subscriptions/listen'
    const requestSignal = message?.id !== undefined ? this.#requests.getStore() : undefined
    const signal = AbortSignal.any([...(init?.signal ? [init.signal] : []),
      ...(requestSignal ? [requestSignal] : []), this.#lifetime.signal, ...(observation ? [] : [AbortSignal.timeout(60000)])])
    let credentials
    try {
      credentials = await this.#authorize(false, signal)
      for (const [name, value] of Object.entries(credentials.variables)) headers.set(name, value)
      signal.throwIfAborted()
    } catch {throw new DispatchRefusal('MCP access expired or was refused before dispatch')}
    const {oauthToken, secrets} = credentials
    let response: Response
    try {response = await (this.#access.fetch ?? fetch)(url, {...init, headers, redirect: 'error', signal})}
    catch (error) {if (signal.aborted) throw error; throw new AccessFailure(transportCode(error) ?? 'HTTP connection failed')}
    if (response.status === 401 && this.#access.authorization && this.#grant && oauthToken)
      await interrupted(this.#access.authorization.rejected(this.#grant, oauthToken, signal), signal)
    {
      const status = response.status, expired = status === 404 && headers.has('mcp-session-id')
      if (expired || (status === 401 && oauthToken) || [408, 429].includes(status) || status >= 500) {
        const delay = retryAfter(response.headers.get('retry-after'), Date.now())
        await response.body?.cancel()
        if (expired) {this.#closed = true; this.invalidate(); this.#lifetime.abort()}
        throw new AccessFailure('HTTP ' + status, status, delay, expired)
      }
    }
    if (!response.body) return response
    const sse = response.headers.get('content-type')?.split(';')[0]?.trim() === 'text/event-stream'
    const ended = () => {if (observation && sse && this.connected) {this.invalidate(); this.#refresh()}}
    const reader = response.body.getReader()
    const source = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {const next = await reader.read(); if (next.done) {reader.releaseLock(); ended(); controller.close()} else controller.enqueue(next.value)}
        catch (error) {reader.releaseLock(); ended(); controller.error(signal.aborted ? error : new AccessFailure(transportCode(error) ?? 'HTTP response interrupted'))}
      },
      async cancel(reason) {try {await reader.cancel(reason)} finally {reader.releaseLock()}}
    })
    const guard = new SecretGuard(secrets).stream(), decoder = new TextDecoder('utf-8', {fatal: true}), encoder = new TextEncoder()
    let bytes = 0, lineBytes = 0, carriageReturn = false
    const body = source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({transform(chunk, controller) {
      // Bound each SSE event, not the lifetime traffic of an observation.
      if (sse) for (const byte of chunk) {
        if (++bytes > 4 * 1048576) throw new Error('MCP SSE event exceeds 4 MiB')
        if (byte === 10 && carriageReturn) {carriageReturn = false; continue}
        carriageReturn = byte === 13
        if (byte === 10 || byte === 13) {if (!lineBytes) bytes = 0; lineBytes = 0}
        else lineBytes++
      }
      else if ((bytes += chunk.byteLength) > 4 * 1048576) throw new Error('MCP HTTP response exceeds 4 MiB')
      const text = guard.write(decoder.decode(chunk, {stream: true}))
      if (text) controller.enqueue(encoder.encode(text))
    }, flush(controller) {const tail = guard.write(decoder.decode()) + guard.end(); if (tail) controller.enqueue(encoder.encode(tail))}}))
    const received = new Headers(response.headers); received.delete('content-length'); received.delete('content-encoding')
    return new Response(body, {status: response.status, statusText: response.statusText, headers: received})
  }
  close(): Promise<void> {
    this.#closed = true
    this.#connected = false
    this.invalidate()
    this.#lifetime.abort()
    return this.#closing ??= (async () => {
      const cleanup = await Promise.allSettled([this.#transport?.close(), this.#client.close()])
      await this.#opening?.catch(() => {})
      await this.#discovering?.catch(() => {}); await this.#refreshing
      await this.#watching
      const failures = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'MCP transport cleanup is unconfirmed')
    })()
  }
}
