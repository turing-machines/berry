import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {randomUUID} from 'node:crypto'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {ListToolsResultSchema, CallToolResultSchema, ResultSchema, McpError, ErrorCode, ToolListChangedNotificationSchema, type Tool as MCPTool} from '@modelcontextprotocol/sdk/types.js'
import {Ajv2020} from 'ajv/dist/2020.js'
import {Ajv} from 'ajv'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import type {ToolResult, RetryRequest} from '../../machine/control/tool.ts'
import {isObject} from '../../utils/object.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {SecretGuard} from '../../adapters/secrets/environment.ts'
import type {ProcessExecutor} from '../../machine/computer.ts'
import {ProcessTransport} from './transport.ts'
import {modelJson} from '../../adapters/models/json-text.ts'
import {mcpConfiguration, type MCPConfiguration} from './configuration.ts'
import {Resource, type ResourceInterface} from '../../machine/resource.ts'
import type {OAuthClient} from '../../adapters/oauth/client.ts'

export type MCPCatalog = {tools: MCPTool[]; public: Record<string, Json> & {catalog: string}}
const interfaces = Object.freeze([Object.freeze({name: 'berry.mcp.tools', version: 1})])

class AccessFailure extends Error {
  readonly retry: RetryRequest
  readonly reset: boolean
  constructor(retry: RetryRequest, reset = false) {super('MCP transport temporarily unavailable'); this.retry = retry; this.reset = reset}
}

function httpRetry(response: Response, refresh: boolean): RetryRequest | undefined {
  const raw = response.headers.get('retry-after')
  const delay = raw === null ? NaN : /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) * 1000 : Date.parse(raw) - Date.now()
  if (Number.isFinite(delay) && delay > 2147483647) return undefined
  if (!(response.status === 401 && refresh) && ![408, 429].includes(response.status) && !(response.status >= 500 && response.status <= 599)) return undefined
  return {kind: response.status === 429 ? 'rate_limit' : 'transient',
    ...(Number.isFinite(delay) ? {after_ms: Math.max(0, Math.ceil(delay))} : {})}
}

function validator(schema: Record<string, unknown>) {
  const draft = schema.$schema
  const ajv = draft === undefined || draft === 'https://json-schema.org/draft/2020-12/schema'
    ? new Ajv2020({strict: true, strictRequired: false, strictTypes: false, addUsedSchema: false})
    : draft === 'http://json-schema.org/draft-07/schema#' ? new Ajv({strict: true, strictRequired: false, strictTypes: false, addUsedSchema: false})
      : undefined
  if (!ajv) throw new Error('Supported MCP schemas are JSON Schema 2020-12 (default) and draft-07; this schema declares another dialect')
  for (const [name, format] of Object.entries(fullFormats)) ajv.addFormat(name, format)
  const validate = ajv.compile(schema)
  return (input: unknown) => validate(input) ? null : ajv.errorsText(validate.errors)
}

// One admitted connection owns the SDK client, transport, observed catalog and
// credential scope. Its identity denotes this local connection incarnation,
// not an upstream session ID, server incarnation or MCP Resource URI. Closing
// releases this connection, not the remote service; replacement needs discovery.
export class MCPConnectionResource extends Resource {
  readonly configuration: MCPConfiguration
  readonly #component: string
  readonly #id: string
  readonly #client = new Client({name: 'berry', version: '0.1.0'}, {capabilities: {}})
  readonly #computer: ProcessExecutor | undefined
  readonly #secrets: SecretResolver
  readonly #send: typeof fetch
  readonly #credentials = new Map<string, string>()
  readonly #authorization: OAuthClient | undefined
  readonly #reconnect: boolean
  #httpTransport: {sessionId?: string} | undefined
  #requestSignal: AbortSignal | undefined
  #grant: string | undefined
  #revision = 0
  #connected = false
  #closed = false
  #opening: Promise<this> | undefined
  #closing: Promise<void> | undefined
  readonly #lifetime = new AbortController()
  constructor(component: string, id: string, configuration: MCPConfiguration, computer: ProcessExecutor | undefined, secrets: SecretResolver, send: typeof fetch, authorization?: OAuthClient, recovery?: Readonly<{reconnect: boolean}>) {
    super(randomUUID())
    if (!component.trim() || !id.trim()) throw new Error('MCP resource requires its supplying component and local ID')
    this.#component = component
    this.#id = id
    this.configuration = mcpConfiguration(configuration, true)
    this.#computer = computer; this.#secrets = secrets; this.#send = send
    this.#authorization = authorization
    this.#reconnect = recovery?.reconnect === true
    this.#client.setNotificationHandler(ToolListChangedNotificationSchema, () => {this.#revision++})
    this.#client.onclose = () => {this.#connected = false; this.#closed = true; this.#lifetime.abort()}
  }
  get id(): string {return this.#id}
  get component(): string {return this.#component}
  get interfaces(): readonly ResourceInterface[] {return interfaces}
  get connected(): boolean {return this.#connected && !this.#closed}

  async #authorize(capture = false, signal = this.#lifetime.signal): Promise<void> {
    const server = this.configuration, environment = server.transport === 'stdio' ? server.environment : server.headers
    const destination = server.transport === 'stdio' ? 'process' : 'mcp:' + new URL(server.url).href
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
    if (server.transport === 'stdio' && !this.#computer?.directory) throw new Error('MCP stdio requires a process supplier with an explicit working-directory policy; no process was launched')
    await this.#authorize(true, signal)
    const transport = server.transport === 'stdio'
      ? new ProcessTransport(this.#computer!, {command: server.command, ...(server.args ? {args: server.args} : {}),
        cwd: await this.#computer!.directory!(server.cwd ?? '.'), timeout: null, bytes: 1048576, inputBytes: 1048576}, server.environment ?? [], signal)
      : this.#httpTransport = new StreamableHTTPClientTransport(new URL(server.url), {reconnectionOptions: {maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1},
        fetch: (url, init) => this.#http(server, url, init)})
    const request = new AbortController()
    this.#requestSignal = AbortSignal.any([signal, request.signal])
    try {
      await this.#client.connect(transport, {signal, timeout: 15000, maxTotalTimeout: 15000})
      await this.#authorize(false, signal)
      signal.throwIfAborted()
      if (this.#closed) throw new Error('MCP transport closed during initialization')
      this.#connected = true
      return this
    } catch (error) {this.#closed = true; await this.#client.close(); await transport.close(); throw error}
    finally {request.abort(); this.#requestSignal = undefined}
  }

  async discover(signal: AbortSignal): Promise<MCPCatalog> {
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    if (!this.connected) throw new Error('MCP connection is not open; no discovery was dispatched')
    await this.#authorize(false, signal)
    const server = this.configuration, revision = this.#revision, tools: MCPTool[] = [], cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const request = new AbortController()
      this.#requestSignal = AbortSignal.any([signal, request.signal])
      let result
      try {result = await this.#client.request({method: 'tools/list', params: cursor ? {cursor} : {}}, ListToolsResultSchema, {signal, timeout: 15000, maxTotalTimeout: 15000})}
      finally {request.abort(); this.#requestSignal = undefined}
      tools.push(...result.tools)
      if (tools.length > 1024 || cursors.size >= 32) throw new Error('MCP catalog exceeds its bounded discovery allowance (1024 Tools, 32 pages)')
      cursor = result.nextCursor
      if (cursor !== undefined) {if (cursors.has(cursor)) throw new Error('MCP catalog repeats a cursor'); cursors.add(cursor)}
    } while (cursor !== undefined)
    if (revision !== this.#revision || new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error('MCP catalog changed during discovery or repeats a Tool name')
    tools.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const description = immutable({server: server.id, connection: this.identity, configuration: address(server),
      tools, permitted: tools.filter(tool => this.#allowed(tool.name)).map(tool => tool.name), implementation: this.#client.getServerVersion() ?? null})
    if (Buffer.byteLength(JSON.stringify(description)) > 1048576) throw new Error('MCP catalog exceeds 1 MiB')
    // A stateless HTTP catalog pins the configured access, credentials and exact
    // contracts, independently of a replaceable local socket. Sessionful servers
    // and processes still require a new choice after their session is replaced.
    const token = this.#reconnect && server.transport === 'http'
      ? address({...description, connection: this.#httpTransport?.sessionId ?? null,
        access: {component: this.component, id: this.id, grant: this.#grant ?? null, credentials: [...this.#credentials]}})
      : address(description)
    return {tools, public: {...description, catalog: token} as MCPCatalog['public']}
  }

  async call(input: {tool?: string; catalog?: string; arguments?: string}, signal: AbortSignal,
    dispatch?: () => Promise<void>, readOnly = false, admission = signal): Promise<ToolResult> {
    let catalog: MCPCatalog
    try {catalog = await this.discover(signal)}
    catch (error) {
      const retry = await this.failure(error, signal, admission)
      if (retry) return retry
      await this.close(); return this.#refuse('MCP discovery failed before Tool dispatch: ' + (error instanceof Error ? error.message : 'unknown transport failure') + '. No requested Tool was called; inspect the connection before explicitly reconnecting.')
    }
    const server = this.configuration
    if (!input.tool || !input.catalog || input.arguments === undefined) return this.#refuse('call requires the exact server, catalog, tool and JSON arguments text from discovery')
    if (input.catalog !== catalog.public.catalog) return this.#refuse('MCP catalog changed; no Tool was dispatched. List again and evaluate the changed contract before a new call.')
    const selected = catalog.tools.find(tool => tool.name === input.tool)
    if (!selected || !this.#allowed(selected.name)) return this.#refuse('MCP Tool is outside this server grant; no Tool was dispatched')
    let argument: Record<string, Json>
    try {
      const parsed = modelJson(input.arguments)
      if (!isObject(parsed)) return this.#refuse('MCP arguments must encode a JSON object')
      argument = parsed as Record<string, Json>
      const invalid = validator(selected.inputSchema)(argument)
      if (invalid) return this.#refuse('MCP input refused before dispatch: ' + invalid)
    } catch (error) {return this.#refuse('MCP input schema cannot be enforced: ' + (error instanceof Error ? error.message : 'invalid schema'))}
    let output: ReturnType<typeof validator> | undefined
    try {if (selected.outputSchema) output = validator(selected.outputSchema)}
    catch {return this.#refuse('MCP output schema is unsupported; no Tool was dispatched')}
    if (selected.execution?.taskSupport === 'required') return this.#refuse('This MCP Tool requires task execution, which is not supported by the finite call contract')
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    try {await this.#authorize(false, signal)}
    catch (error) {return this.#refuse((error instanceof Error ? error.message : 'MCP credential is unavailable') + '; no Tool was dispatched')}
    const request = new AbortController()
    this.#requestSignal = AbortSignal.any([signal, request.signal])
    try {
      await dispatch?.()
      const result = immutable(await this.#client.request({method: 'tools/call', params: {name: selected.name, arguments: argument}}, ResultSchema, {signal, timeout: 60000, maxTotalTimeout: 60000})) as Json
      const data = result as {isError?: boolean; structuredContent?: Json}
      const parsed = CallToolResultSchema.safeParse(result)
      const invalid = !parsed.success ? parsed.error.message : data.isError ? null : output?.(data.structuredContent)
      return {isError: data.isError === true || !!invalid, content: {parts: [{text: JSON.stringify({server: server.id, catalog: input.catalog, tool: selected.name,
        result, ...(invalid ? {validation: {error: invalid, effects: 'The server replied. Its result failed the advertised output schema; do not replay the Tool.'}} : {})})}]}}
    } catch (error) {
      if (readOnly) {
        const retry = await this.failure(error, signal, admission)
        if (retry) return retry
      }
      await this.close()
      if (error instanceof McpError && error.code !== ErrorCode.ConnectionClosed && error.code !== ErrorCode.RequestTimeout)
        return {isError: true, content: {parts: [{text: JSON.stringify({server: server.id, catalog: input.catalog, tool: selected.name,
          error: {code: error.code, message: error.message, ...(error.data === undefined ? {} : {data: error.data})},
          effects: 'The server returned a protocol error. This does not prove absence of side effects; no automatic replay was attempted.'})}]}}
      throw new Error('MCP reply was not obtained after dispatch; effects may have occurred. Inspect the external system before an owner reconciles this call. No automatic replay was attempted.')
    } finally {request.abort(); this.#requestSignal = undefined}
  }
  async failure(error: unknown, signal: AbortSignal, admission = signal): Promise<ToolResult | undefined> {
    admission.throwIfAborted()
    const timeout = signal.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
      || error instanceof DOMException && error.name === 'TimeoutError'
    if (!timeout) signal.throwIfAborted()
    const retry = error instanceof AccessFailure ? error.retry
      : timeout || error instanceof McpError && error.code === ErrorCode.RequestTimeout ? {kind: 'connection' as const} : undefined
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
    const signal = AbortSignal.any([...(init?.signal ? [init.signal] : []),
      ...(init?.method === 'POST' && this.#requestSignal ? [this.#requestSignal] : []), this.#lifetime.signal, AbortSignal.timeout(60000)])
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
    const reader = response.body.getReader()
    const source = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {const next = await reader.read(); if (next.done) {reader.releaseLock(); controller.close()} else controller.enqueue(next.value)}
        catch (error) {reader.releaseLock(); controller.error(signal.aborted ? error : new AccessFailure({kind: 'connection'}))}
      },
      async cancel(reason) {try {await reader.cancel(reason)} finally {reader.releaseLock()}}
    })
    const guard = new SecretGuard(values).stream(), decoder = new TextDecoder('utf-8', {fatal: true}), encoder = new TextEncoder()
    let bytes = 0
    const body = source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({transform(chunk, controller) {
      if ((bytes += chunk.byteLength) > 4 * 1048576) throw new Error('MCP HTTP response exceeds 4 MiB')
      const text = guard.write(decoder.decode(chunk, {stream: true}))
      if (text) controller.enqueue(encoder.encode(text))
    }, flush(controller) {const tail = guard.write(decoder.decode()) + guard.end(); if (tail) controller.enqueue(encoder.encode(tail))}}))
    const received = new Headers(response.headers); received.delete('content-length'); received.delete('content-encoding')
    return new Response(body, {status: response.status, statusText: response.statusText, headers: received})
  }
  close(): Promise<void> {
    this.#closed = true
    this.#connected = false
    this.#lifetime.abort()
    return this.#closing ??= (async () => {await this.#opening?.catch(() => {}); await this.#client.close()})()
  }
}
