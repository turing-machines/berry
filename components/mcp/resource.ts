import {MCPClient} from '../../adapters/mcp/client.ts'
import {randomUUID} from 'node:crypto'
import {AsyncLocalStorage} from 'node:async_hooks'
import {setTimeout as delay} from 'node:timers/promises'
import {StreamableHTTPClientTransport, ProtocolError, SdkError, SdkErrorCode, type Tool as MCPTool, type Task} from '@modelcontextprotocol/client'
import {CallToolResultSchema, CreateTaskResultSchema, GetTaskResultSchema, ResultSchema} from '@modelcontextprotocol/core'
import type {ToolDefinition} from '../../machine/control/tool-definition.ts'
import {documentValidator} from '../../machine/control/schema-document.ts'
import {address, encode, immutable, type Json} from '../../machine/memory/value.ts'
import type {ToolResult, RetryRequest} from '../../machine/control/tool.ts'
import {isObject} from '../../utils/object.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {SecretGuard} from '../../adapters/secrets/environment.ts'
import type {ServiceIOUse} from '../../machine/services.ts'
import {ProcessTransport} from './transport.ts'
import {mcpConfiguration, type MCPConfiguration} from './configuration.ts'
import {Resource, type ResourceInterface} from '../../machine/resource.ts'
import type {OAuthClient} from '../../adapters/oauth/client.ts'
import type {MCPContinuation} from './operation.ts'

export class MCPUncertain extends Error {}
export function mcpModelVisible(tool: MCPTool): boolean {
  const ui = tool._meta?.ui
  if (!isObject(ui) || ui.visibility === undefined) return true
  return Array.isArray(ui.visibility) && ui.visibility.every(value => value === 'model' || value === 'app') && ui.visibility.includes('model')
}
export function mcpToolDefinition(tool: MCPTool): ToolDefinition {
  return {name: tool.name, title: (tool.title ?? tool.name).slice(0, 256),
    description: tool.description ?? tool.name, input: {type: 'object', document: encode(tool.inputSchema)}, output: {type: 'object'}}
}
export type MCPCatalog = {contracts: Readonly<Record<string, string>>; tools: MCPTool[]}
const interfaces = Object.freeze([Object.freeze({name: 'berry.mcp.tools', version: 1})])

class AccessFailure extends Error {
  readonly retry: RetryRequest
  readonly reset: boolean
  constructor(retry: RetryRequest, reset = false) {super('MCP transport temporarily unavailable'); this.retry = retry; this.reset = reset}
}

function httpRetry(response: Response, refresh: boolean): RetryRequest | undefined {
  const raw = response.headers.get('retry-after')
  const delay = raw === null ? NaN : /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) * 1000 : Date.parse(raw) - Date.now()
  if (delay > 2147483647) return undefined
  if (!(response.status === 401 && refresh) && ![408, 429].includes(response.status) && !(response.status >= 500 && response.status <= 599)) return undefined
  return {kind: response.status === 429 ? 'rate_limit' : 'transient',
    ...(Number.isFinite(delay) ? {after_ms: Math.max(0, Math.ceil(delay))} : {})}
}

// One admitted connection owns the SDK client, transport, observed catalog and
// credential scope. Its identity denotes this local connection incarnation,
// not an upstream session ID, server incarnation or MCP Resource URI. Closing
// releases this connection, not the remote service; replacement needs discovery.
export class MCPConnectionResource extends Resource {
  readonly configuration: MCPConfiguration
  readonly #client = new MCPClient({name: 'berry', version: '0.1.0'}, {capabilities: {}, versionNegotiation: {mode: 'auto'}, inputRequired: {autoFulfill: false}, listMaxPages: 32})
  readonly #process: ((signal: AbortSignal) => Promise<ServiceIOUse>) | undefined
  readonly #secrets: SecretResolver
  readonly #send: typeof fetch
  readonly #credentials = new Map<string, string>()
  readonly #authorization: OAuthClient | undefined
  readonly #reconnect: boolean
  #httpTransport: StreamableHTTPClientTransport | undefined
  #transport: {close(): Promise<void>} | undefined
  readonly #requests = new AsyncLocalStorage<AbortSignal>()
  #snapshot: {revision: number; expires: number; reusableUntil: number; catalog: MCPCatalog} | undefined
  #discovering: Promise<MCPCatalog> | undefined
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
  constructor(component: string, id: string, configuration: MCPConfiguration, process: ((signal: AbortSignal) => Promise<ServiceIOUse>) | undefined, secrets: SecretResolver, send: typeof fetch, authorization?: OAuthClient, recovery?: Readonly<{reconnect: boolean}>) {
    super(component, id, randomUUID())
    this.configuration = mcpConfiguration(configuration, true)
    this.#process = process; this.#secrets = secrets; this.#send = send
    this.#authorization = authorization
    this.#reconnect = recovery?.reconnect === true
    this.#client.setNotificationHandler('notifications/tools/list_changed', () => {this.invalidate(); this.#refresh()})
    this.#client.onclose = () => {this.#connected = false; this.#closed = true; this.invalidate(); this.#lifetime.abort()}
  }
  get interfaces(): readonly ResourceInterface[] {return interfaces}
  get connected(): boolean {return this.#connected && !this.#closed}
  invalidate(): void {this.#revision++; this.#snapshot = undefined; clearTimeout(this.#refreshTimer); this.#refreshTimer = undefined}
  get catalog(): MCPCatalog | undefined {
    return this.connected && this.#snapshot && this.#snapshot.expires > Date.now() ? this.#snapshot.catalog : undefined
  }

  async #authorize(capture = false, signal = this.#lifetime.signal): Promise<void> {
    const server = this.configuration, environment = server.transport === 'stdio' ? server.environment : server.headers
    const destination = server.transport === 'stdio' ? 'process' : 'mcp:' + new URL((server as Extract<MCPConfiguration, {transport: 'http'}>).url).href
    if (server.transport === 'http' && server.authorization) {
      if (!this.#authorization) throw new Error('OAuth access is unavailable; connect this resource in component settings')
      const access = await this.#authorization.use(signal, capture ? undefined : this.#grant)
      if (capture) this.#grant = access.grant
    }
    for (const entry of environment ?? []) if (entry.secret !== undefined) {
      const selected = await this.#secrets.use(entry.secret, destination)
      if (capture) this.#credentials.set(entry.secret, selected.version)
      else if (this.#credentials.get(entry.secret) !== selected.version) throw new Error('Selected MCP credential changed; disconnect and explicitly discover a new connection before dispatch')
    }
  }
  open(signal: AbortSignal): Promise<this> {
    if (this.#closed) return Promise.reject(new Error('MCP resource is closed; create an explicit new connection'))
    return this.#opening ??= this.#open(signal)
  }
  async #open(signal: AbortSignal): Promise<this> {
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    const server = this.configuration
    if (server.transport === 'stdio' && !this.#process) throw new Error('MCP stdio requires the configured process service')
    await this.#authorize(true, signal)
    const transport = this.#transport = server.transport === 'stdio' ? new ProcessTransport(this.#process!)
      : this.#httpTransport = new StreamableHTTPClientTransport(new URL((server as Extract<MCPConfiguration, {transport: 'http'}>).url), {reconnectionOptions: {maxRetries: 3, initialReconnectionDelay: 1000, maxReconnectionDelay: 30000, reconnectionDelayGrowFactor: 2},
        fetch: (url, init) => this.#http(server as Extract<MCPConfiguration, {transport: 'http'}>, url, init)})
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

  async discover(signal: AbortSignal): Promise<MCPCatalog> {
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    if (!this.connected) throw new Error('MCP connection is not open; no discovery was dispatched')
    await this.#authorize(false, signal)
    if (this.#snapshot && this.#snapshot.revision === this.#revision && this.#snapshot.reusableUntil > Date.now()) return this.#snapshot.catalog
    // Discovery belongs to the connection. One cancelled reader cannot cancel a
    // peer's initialization. Every reader still has its own bounded admission.
    const discovery = this.#discovering ??= this.#discover().finally(() => {this.#discovering = undefined})
    return new Promise<MCPCatalog>((resolve, reject) => {
      const aborted = () => reject(signal.reason)
      signal.addEventListener('abort', aborted, {once: true})
      discovery.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted))
      if (signal.aborted) aborted()
    })
  }
  async #discover(): Promise<MCPCatalog> {
    const signal = AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(30000)])
    const server = this.configuration, revision = this.#revision
    // The SDK owns pagination and modern x-mcp-header exclusion. Bypass its
    // response cache: this exact connection already owns the observed catalog.
    const result = await this.#requests.run(signal, () => this.#client.listTools(undefined, {cacheMode: 'bypass', signal, timeout: 15000, maxTotalTimeout: 15000}))
    const tools = result.tools, ttl = typeof result.ttlMs === 'number' ? Math.min(60000, Math.max(0, result.ttlMs)) : 60000
    if (tools.length > 1024) throw new Error('MCP catalog exceeds its bounded discovery allowance (1024 Tools, 32 pages)')
    if (revision !== this.#revision || new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error('MCP catalog changed during discovery or repeats a Tool name')
    tools.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const description = immutable({server: server.id, connection: this.identity, configuration: address(server),
      tools, permitted: tools.filter(tool => this.#allowed(tool.name)).map(tool => tool.name), implementation: this.#client.getServerVersion() ?? null})
    if (Buffer.byteLength(JSON.stringify(description)) > 1048576) throw new Error('MCP catalog exceeds 1 MiB')
    // Configured access pins contracts and grants across process restoration.
    // An HTTP session remains part of its credential/session scope. Retained
    // dispatch receipts, not connection identity, fence uncertain effects.
    const scope = {...description, tools: undefined, permitted: undefined, connection: this.#reconnect
      ? server.transport === 'http' ? this.#httpTransport?.sessionId ?? null : null : this.identity,
      access: {component: this.component, id: this.id, grant: this.#grant ?? null, credentials: [...this.#credentials]}}
    const {tools: _tools, permitted: _permitted, ...authority} = scope
    const contracts = Object.fromEntries(tools.map(tool => [tool.name, address({authority, tool})]))
    const catalog = immutable({tools, contracts}) as MCPCatalog
    // Notifications invalidate immediately. A finite freshness bound also covers
    // peers without notifications and stateless HTTP transports without SSE.
    // A native selection retains an observed contract for at most one minute.
    // Dispatch may reuse that response only within the peer's shorter TTL;
    // ttlMs=0 therefore revalidates every call without hiding all selections.
    // This owner never shares a response across connections or credentials,
    // including responses marked public by a peer.
    this.#snapshot = {revision, expires: Date.now() + 60000, reusableUntil: Date.now() + ttl, catalog}
    this.#scheduleRefresh()
    return catalog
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

  async call(input: {tool: string; catalog: string; arguments: Record<string, Json>}, signal: AbortSignal,
    dispatch?: () => Promise<void>, readOnly = false, admission = signal, definition?: ToolDefinition, continuation?: MCPContinuation): Promise<ToolResult> {
    let catalog: MCPCatalog
    try {catalog = await this.discover(signal)}
    catch (error) {
      const retry = await this.failure(error, signal, admission)
      if (retry) return retry
      await this.close(); return this.#refuse('MCP discovery failed before Tool dispatch: ' + (error instanceof Error ? error.message : 'unknown transport failure') + '. No requested Tool was called; inspect the connection before explicitly reconnecting.')
    }
    const server = this.configuration
    if (!input.tool || !input.catalog || input.arguments === undefined) return this.#refuse('The selected MCP contract is incomplete')
    if (input.catalog !== catalog.contracts[input.tool]) return this.#refuse('MCP catalog changed; no Tool was dispatched. Use a currently offered contract for a new decision; do not replay an earlier effect.')
    const selected = catalog.tools.find(tool => tool.name === input.tool)
    if (!selected || !this.#allowed(selected.name) || !mcpModelVisible(selected)) return this.#refuse('MCP Tool is outside this server grant or agent visibility; no Tool was dispatched')
    // The exact selection above owns the upstream name and schema. A recorded
    // callable label is presentation, never a second operation address.
    if (definition && address(definition) !== address({...mcpToolDefinition(selected), name: definition.name})) return this.#refuse('Selected MCP definition does not match its original contract; no Tool was dispatched')
    let argument: Record<string, Json>
    try {
      const parsed = input.arguments
      if (!isObject(parsed)) return this.#refuse('MCP arguments must be a JSON object')
      argument = parsed as Record<string, Json>
      const invalid = documentValidator(encode(selected.inputSchema))(argument)
      if (invalid) return this.#refuse('MCP input refused before dispatch: ' + invalid)
    } catch (error) {return this.#refuse('MCP input schema cannot be enforced: ' + (error instanceof Error ? error.message : 'invalid schema'))}
    let output: ReturnType<typeof documentValidator> | undefined
    try {if (selected.outputSchema) output = documentValidator(encode(selected.outputSchema))}
    catch {return this.#refuse('MCP output schema is unsupported; no Tool was dispatched')}
    const tasks = selected.execution?.taskSupport !== undefined && selected.execution.taskSupport !== 'forbidden'
      && !!this.#client.getServerCapabilities()?.tasks?.requests?.tools?.call
    if (selected.execution?.taskSupport === 'required' && (!tasks || !continuation))
      return this.#refuse('This MCP Tool requires negotiated task support and durable task receipt retention; no Tool was dispatched')
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    try {await this.#authorize(false, signal)}
    catch (error) {return this.#refuse((error instanceof Error ? error.message : 'MCP credential is unavailable') + '; no Tool was dispatched')}
    let task = continuation?.task
    try {
      const options = {signal, timeout: 60000, maxTotalTimeout: 60000}
      const result = immutable(await this.#requests.run(signal, async () => {
        if (!task) {
          await dispatch?.()
          if (!tasks || !continuation) {
            // Keep SDK parameter headers and exact-definition refusal without
            // duplicate output validation or replacement-catalog retries.
            const {outputSchema: _outputSchema, ...wireDefinition} = selected
            return this.#client.callTool({name: selected.name, arguments: argument},
              {toolDefinition: wireDefinition, ...options, allowInputRequired: true})
          }
          const receipt = await this.#client.request({method: 'tools/call', params: {name: selected.name, arguments: argument, task: {}}}, CreateTaskResultSchema, options)
          task = receipt.task
          await continuation.accept(task)
        }
        return this.#taskResult(task, signal)
      })) as Json
      const data = result as {isError?: boolean; structuredContent?: Json}
      const parsed = CallToolResultSchema.safeParse(result)
      const invalid = (result as {resultType?: string}).resultType === 'input_required'
        ? 'The peer requested a continuation. This connection declares no interactive client capabilities; its original response is retained and no continuation or Tool replay was sent.'
        : !parsed.success ? parsed.error.message : data.isError ? null : output?.(data.structuredContent)
      // The operation owner retains this exact decoded reply before the shared
      // Content presenter projects model parts and independently admitted output.
      return {isError: data.isError === true || !!invalid, content: {server: server.id, catalog: input.catalog, tool: selected.name,
        result, ...(invalid ? {validation: {error: invalid, effects: 'The server replied. Its result failed validation; do not replay the Tool.'}} : {})}}

    } catch (error) {
      if (readOnly || task) {
        const retry = await this.failure(error, signal, admission)
        if (retry) return task ? {...retry, retry: {...retry.retry!, mode: 'recover'}} : retry
      }
      if (error instanceof ProtocolError)
        return {isError: true, content: {parts: [{text: JSON.stringify({server: server.id, catalog: input.catalog, tool: selected.name,
          error: {code: error.code, message: error.message, ...(error.data === undefined ? {} : {data: error.data})},
          effects: 'The server returned a protocol error. This does not prove absence of side effects; no automatic replay was attempted.'})}]}}
      throw new MCPUncertain('MCP reply was not obtained after dispatch; effects may have occurred. Inspect the external system before an owner reconciles this call. No automatic replay was attempted.')
    }
  }
  async #taskResult(receipt: Task, signal: AbortSignal): Promise<Json> {
    const options = {signal, timeout: 60000, maxTotalTimeout: 60000}
    let task = receipt
    // The SDK's stream helper drops failed-task results and its poll sleep is
    // not abortable. Use its protocol methods, retaining every terminal result.
    for (;;) {
      signal.throwIfAborted()
      if (['completed', 'failed', 'cancelled', 'input_required'].includes(task.status))
        return await this.#client.request({method: 'tasks/result', params: {taskId: task.taskId}}, ResultSchema, options) as Json
      const interval = task.pollInterval ?? 1000
      if (!Number.isSafeInteger(interval) || interval < 0 || interval > 2147483647)
        throw new Error('MCP task poll interval is outside the supported finite timer range')
      await delay(interval, undefined, {signal})
      const next = await this.#client.request({method: 'tasks/get', params: {taskId: task.taskId}}, GetTaskResultSchema, options)
      if (next.taskId !== receipt.taskId) throw new Error('MCP task status changed the original task identity')
      task = next
    }
  }
  async failure(error: unknown, signal: AbortSignal, admission = signal): Promise<ToolResult | undefined> {
    admission.throwIfAborted()
    const timeout = signal.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
      || error instanceof DOMException && error.name === 'TimeoutError'
    if (!timeout) signal.throwIfAborted()
    const retry = error instanceof AccessFailure ? error.retry
      : timeout || error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout ? {kind: 'connection' as const} : undefined
    if (!retry) return undefined
    if (error instanceof AccessFailure && error.reset) await this.close()
    return {isError: true, content: {error: {type: 'mcp_access_unavailable', message: 'MCP access temporarily unavailable; this attempt is qualified for bounded repetition by Control.'}}, retry}
  }
  #allowed(name: string) {return this.configuration.tools.includes('*') || this.configuration.tools.includes(name)}
  #refuse(message: string): ToolResult {return {isError: true, content: {error: {type: 'mcp_refusal', message}}}}

  async #http(server: Extract<MCPConfiguration, {transport: 'http'}>, url: string | URL, init?: RequestInit): Promise<Response> {
    const target = new URL(server.url)
    if (new URL(url).href !== target.href) throw new Error('MCP request leaves its configured endpoint')
    const headers = new Headers(init?.headers), values: string[] = []
    let oauthToken: string | undefined
    // The SDK owns JSON-RPC correlation, while this async scope carries each
    // HTTP request's cancellation. Cancellation notifications must still send.
    const message = init?.method === 'POST' && typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    const observation = (init?.method ?? 'GET') === 'GET' || message?.method === 'subscriptions/listen'
    const requestSignal = message?.id !== undefined ? this.#requests.getStore() : undefined
    const signal = AbortSignal.any([...(init?.signal ? [init.signal] : []),
      ...(requestSignal ? [requestSignal] : []), this.#lifetime.signal, ...(observation ? [] : [AbortSignal.timeout(60000)])])
    if (server.authorization) {
      if (!this.#authorization || !this.#grant) throw new Error('Original OAuth grant is unavailable')
      const selected = await this.#authorization.use(signal, this.#grant)
      oauthToken = selected.token
      headers.set('authorization', 'Bearer ' + selected.token); values.push(selected.token)
    }
    for (const entry of server.headers ?? []) {
      const selected = entry.secret === undefined ? undefined : await this.#secrets.use(entry.secret, 'mcp:' + target.href)
      if (selected && selected.version !== this.#credentials.get(entry.secret!)) throw new Error('Selected MCP credential changed; no HTTP request was dispatched')
      const value = selected ? selected.value : entry.value!
      headers.set(entry.name, value)
      if (entry.secret !== undefined) values.push(value)
    }
    signal.throwIfAborted()
    let response: Response
    try {response = await this.#send(url, {...init, headers, redirect: 'error', signal})}
    catch (error) {if (signal.aborted) throw error; throw new AccessFailure({kind: 'connection'})}
    if (response.status === 401 && this.#authorization && this.#grant && oauthToken)
      await this.#authorization.rejected(this.#grant, oauthToken, signal)
    {
      const retry = httpRetry(response, !!oauthToken), expired = response.status === 404 && headers.has('mcp-session-id')
      if (retry || expired) {await response.body?.cancel(); throw new AccessFailure(retry ?? {kind: 'connection'}, expired)}
    }
    if (!response.body) return response
    const sse = response.headers.get('content-type')?.split(';')[0]?.trim() === 'text/event-stream'
    const ended = () => {if (observation && sse && this.connected) {this.invalidate(); this.#refresh()}}
    const reader = response.body.getReader()
    const source = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {const next = await reader.read(); if (next.done) {reader.releaseLock(); ended(); controller.close()} else controller.enqueue(next.value)}
        catch (error) {reader.releaseLock(); ended(); controller.error(signal.aborted ? error : new AccessFailure({kind: 'connection'}))}
      },
      async cancel(reason) {try {await reader.cancel(reason)} finally {reader.releaseLock()}}
    })
    const guard = new SecretGuard(values).stream(), decoder = new TextDecoder('utf-8', {fatal: true}), encoder = new TextEncoder()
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
