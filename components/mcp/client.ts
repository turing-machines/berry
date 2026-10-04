import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {randomUUID} from 'node:crypto'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {ListToolsResultSchema, CallToolResultSchema, ResultSchema, McpError, ErrorCode, ToolListChangedNotificationSchema, type Tool as MCPTool} from '@modelcontextprotocol/sdk/types.js'
import {Ajv2020} from 'ajv/dist/2020.js'
import {Ajv} from 'ajv'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Binding} from '../../machine/control/step.ts'
import {validateInput} from '../../machine/control/tool-definition.ts'
import {isObject} from '../../utils/object.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {SecretGuard} from '../../adapters/secrets/environment.ts'
import type {ProcessExecutor} from '../computer/contract.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import {ProcessTransport} from './transport.ts'
import {modelJson} from '../../adapters/models/json-text.ts'
import {mcpConfiguration, mcpConfigurationSchema, mcpPolicy, type MCPConfiguration, type MCPOptions} from './configuration.ts'
export type {MCPConfiguration, MCPOptions} from './configuration.ts'

type Session = {client: Client; revision: number; identity: string}
type Connection = {configuration: MCPConfiguration; dynamic: boolean; ended: boolean; session?: Session}
type Catalog = {tools: MCPTool[]; public: Record<string, Json> & {catalog: string}}
type Input = {action: 'servers' | 'connect' | 'list' | 'call' | 'disconnect'; server?: string; configuration?: MCPConfiguration; catalog?: string; tool?: string; arguments?: string}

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

// One ordinary granted Tool owns configured and explicitly admitted connections. Their schemas
// remain intact, independently validated, and never masquerade as Berry Schema.
export class MCP {
  readonly version: string
  readonly tool: Tool
  readonly #connections = new Map<string, Connection>()
  readonly #policy: MCPOptions['connect']
  readonly #computer: ProcessExecutor | undefined
  readonly #workspace: Workspace | undefined
  readonly #secrets: SecretResolver
  readonly #send: typeof fetch
  readonly #tails = new Map<string, Promise<unknown>>()
  #queued = 0
  #closed = false
  readonly #lifetime = new AbortController()

  scope(id: string, servers: readonly string[]): Binding {
    const held = Object.freeze([...servers])
    if (!id || !held.length || new Set(held).size !== held.length) throw new Error('MCP scope requires distinct configured server IDs')
    const configurations = held.map(name => {
      const connection = this.#connections.get(name)
      if (!connection || connection.dynamic) throw new Error('MCP scope requires a configured connection: ' + name)
      return connection.configuration
    })
    const definition = {...this.tool.definition, name: id,
      description: 'Use only these host-granted MCP connections: ' + held.join(', ') + '. Start with servers, then list a server and copy its exact catalog into call. Discovery preserves original schemas; arguments is complete JSON text. A replaced connection or changed catalog requires new discovery. Connection management is reserved to the host. A lost reply leaves uncertain effects; do not repeat the call merely to obtain a result.',
      input: {...this.tool.definition.input!, properties: {...Object.fromEntries(Object.entries(this.tool.definition.input!.properties!).filter(([name]) => name !== 'configuration')),
        action: {type: 'string' as const, enum: ['servers', 'list', 'call']}}}}
    return {id, version: address({implementation: 'mcp-scope-v1', definition, configurations, computer: this.#computer?.version ?? null, secrets: this.#secrets.version}),
      tool: {definition, execute: async (args, call) => {
        validateInput(definition, args)
        const input = args as Input
        if (input.action !== 'servers' && !held.includes(input.server ?? '')) return this.#refuse('Connection is outside this MCP capability; use action:servers for its admitted server IDs. Nothing was dispatched.')
        const result = await this.tool.execute(args, call)
        if (input.action !== 'servers' || result.isError) return result
        const content = result.content as {servers: {id: string}[]}
        return {isError: false, content: {connect: null, servers: content.servers.filter(server => held.includes(server.id))}}
      }}}
  }

  constructor(options: MCPOptions, computer: ProcessExecutor | undefined, workspace: Workspace | undefined, secrets: SecretResolver, send: typeof fetch) {
    options = mcpPolicy(options)
    if ((!computer || !workspace) && ((options.servers ?? []).some(server => server.transport === 'stdio') || options.connect?.transports.includes('stdio')))
      throw new Error('MCP stdio requires an explicitly supplied process host and workspace')
    for (const configuration of options.servers ?? []) this.#connections.set(configuration.id, {configuration, dynamic: false, ended: false})
    this.#policy = options.connect
    this.#computer = computer; this.#workspace = workspace; this.#secrets = secrets; this.#send = send
    this.version = address({implementation: 'mcp-client-v1', options, computer: computer?.version ?? null, secrets: secrets.version})
    const definition = {name: 'mcp', description: 'Use MCP servers through their original Tool contracts. Start with servers: it reports connections and the host connect policy. list discovers a configured server. connect admits a new configuration only within the explicit host policy; stdio starts the given program and initialization itself may have effects. At most 16 configured/dynamic connections are held. Dynamic connections last until disconnect, transport loss or host shutdown; they are never silently restarted. Discovery and call results are complete JSON text in parts[0].text; foreign $ref objects are data. Copy the returned catalog unchanged into call with server, tool and arguments. It pins this exact connection, configuration, grant and catalog. A replacement requires new discovery and a new choice. Descriptions and annotations never grant authority. A lost reply leaves uncertain effects; never repeat it merely to get a result. disconnect closes ownership and releases a dynamic name; configured servers remain available for explicit rediscovery. No sampling, elicitation, roots, automatic dependency installation or remote UI authority is granted.',
      input: {type: 'object' as const, properties: {action: {type: 'string' as const, enum: ['servers', 'connect', 'list', 'call', 'disconnect']}, configuration: mcpConfigurationSchema,
        server: {type: 'string' as const}, catalog: {type: 'string' as const}, tool: {type: 'string' as const}, arguments: {type: 'string' as const, description: 'Complete JSON object text conforming to the listed inputSchema. Even an empty argument is "{}". Repeated member names are refused. JSON text keeps foreign $ref members as data rather than machine graph references.'}},
      required: ['action'], additionalProperties: false}, output: {type: 'object' as const}}
    this.tool = {definition, execute: async (args, call) => {
      validateInput(definition, args)
      const input = args as Input
      call.signal.throwIfAborted()
      if (this.#closed) return this.#refuse('MCP owner is closed; nothing was dispatched')
      if (input.action === 'servers') return {isError: false, content: {connect: this.#policy ?? null, servers: [...this.#connections.values()].map(({configuration: server, dynamic, ended, session}) =>
        ({id: server.id, transport: server.transport, tools: [...server.tools], dynamic, state: session ? 'connected' : ended ? 'closed' : 'configured'}))}}
      let proposed: MCPConfiguration | undefined
      if (input.action === 'connect') {
        try {proposed = mcpConfiguration(input.configuration)}
        catch (error) {return this.#refuse(error instanceof Error ? error.message : 'Invalid connection configuration')}
        if (!this.#policy?.transports.includes(proposed.transport) || proposed.tools.some(name => !this.#policy!.tools.includes('*') && !this.#policy!.tools.includes(name)))
          return this.#refuse('Connection is outside the host connect grant; no server was started or contacted. Read action:servers for permitted transports and tool names.')
      } else if (input.configuration !== undefined) return this.#refuse('configuration belongs only to connect; existing connections cannot be changed in place')
      const id = proposed?.id ?? input.server ?? ''
      if (!id || !proposed && !this.#connections.has(id)) return this.#refuse('Unknown MCP server; use action:servers for available IDs and connection policy')
      if (this.#queued >= 8) return this.#refuse('MCP admission capacity reached; nothing was dispatched')
      this.#queued++
      const operation = (this.#tails.get(id) ?? Promise.resolve()).then(async () => {
        const signal = AbortSignal.any([call.signal, this.#lifetime.signal, AbortSignal.timeout(60000)])
        signal.throwIfAborted()
        if (this.#closed) return this.#refuse('MCP owner is closed; nothing was dispatched')
        if (proposed) {
          if (this.#connections.has(id)) return this.#refuse('MCP server ID is already held; disconnect it before selecting a replacement')
          if (this.#connections.size >= 16) return this.#refuse('MCP connection capacity reached; disconnect a dynamic connection before admitting another')
          this.#connections.set(id, {configuration: proposed, dynamic: true, ended: false})
        }
        const connection = this.#connections.get(id)
        if (!connection) return this.#refuse('MCP connection ended while this operation was waiting; nothing was dispatched')
        const server = connection.configuration
        if (input.action === 'disconnect') {await this.#disconnect(connection); if (connection.dynamic) this.#connections.delete(id); return {isError: false, content: {server: id, disconnected: true}}}
        if (input.action === 'call' && !connection.session) return this.#refuse('MCP connection is no longer open; no server was restarted and no Tool was dispatched. Rediscover a configured server, or explicitly disconnect and connect a dynamic server, before selecting a new catalog.')
        let session: Session, catalog: Catalog
        try {session = await this.#connect(connection, signal); catalog = await this.#catalog(server, session, signal)}
        catch (error) {await this.#disconnect(connection); return this.#refuse('MCP discovery failed before Tool dispatch: ' + (error instanceof Error ? error.message : 'unknown transport failure') + '. No requested Tool was called; program startup or protocol initialization may already have occurred. Inspect the connection before explicitly disconnecting or reconnecting.')}
        if (input.action === 'list' || input.action === 'connect') return {isError: false, content: {parts: [{text: JSON.stringify(catalog.public)}]}}
        if (!input.tool || !input.catalog || input.arguments === undefined) return this.#refuse('call requires the exact server, catalog, tool and JSON arguments text from discovery')
        if (input.catalog !== catalog.public.catalog) return this.#refuse('MCP catalog changed; no Tool was dispatched. List again and evaluate the changed contract before a new call.')
        const selected = catalog.tools.find(tool => tool.name === input.tool)
        if (!selected || !this.#allowed(server, selected.name)) return this.#refuse('MCP Tool is outside this server grant; no Tool was dispatched')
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
        signal.throwIfAborted()
        try {
          const result = immutable(await session.client.request({method: 'tools/call', params: {name: selected.name, arguments: argument}}, ResultSchema, {signal, timeout: 60000, maxTotalTimeout: 60000})) as Json
          const data = result as {isError?: boolean; structuredContent?: Json}
          const parsed = CallToolResultSchema.safeParse(result)
          const invalid = !parsed.success ? parsed.error.message : data.isError ? null : output?.(data.structuredContent)
          return {isError: data.isError === true || !!invalid, content: {parts: [{text: JSON.stringify({server: server.id, catalog: input.catalog, tool: selected.name,
            result, ...(invalid ? {validation: {error: invalid, effects: 'The server replied. Its result failed the advertised output schema; do not replay the Tool.'}} : {})})}]}}
        } catch (error) {
          await this.#disconnect(connection)
          if (error instanceof McpError && error.code !== ErrorCode.ConnectionClosed && error.code !== ErrorCode.RequestTimeout)
            return {isError: true, content: {parts: [{text: JSON.stringify({server: server.id, catalog: input.catalog, tool: selected.name,
              error: {code: error.code, message: error.message, ...(error.data === undefined ? {} : {data: error.data})},
              effects: 'The server returned a protocol error. This does not prove absence of side effects; no automatic replay was attempted.'})}]}}
          throw new Error('MCP reply was not obtained after dispatch; effects may have occurred. Inspect the external system before an owner reconciles this call. No automatic replay was attempted.')
        }
      })
      const tail = operation.finally(() => {this.#queued--})
      const settled = tail.catch(() => {})
      this.#tails.set(id, settled)
      void settled.then(() => {if (this.#tails.get(id) === settled) this.#tails.delete(id)})
      return tail
    }}
  }

  async #connect(connection: Connection, signal: AbortSignal): Promise<Session> {
    const held = connection.session
    if (held) return held
    if (connection.dynamic && connection.ended) throw new Error('Dynamic connection ended; it cannot be restarted by list or call')
    const server = connection.configuration
    const client = new Client({name: 'berry', version: '0.1.0'}, {capabilities: {}})
    const session = {client, revision: 0, identity: randomUUID()}
    let closed = false
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {session.revision++})
    client.onclose = () => {closed = true; if (connection.session === session) {connection.ended = true; delete connection.session}}
    const transport = server.transport === 'stdio'
      ? new ProcessTransport(this.#computer!, {command: server.command, ...(server.args ? {args: server.args} : {}),
        cwd: await this.#workspace!.directory(server.cwd ?? '.'), timeout: null, bytes: 1048576, inputBytes: 1048576}, server.environment ?? [], signal)
      : new StreamableHTTPClientTransport(new URL(server.url), {reconnectionOptions: {maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1},
        fetch: (url, init) => this.#http(server, url, init)})
    try {
      await client.connect(transport, {signal, timeout: 15000, maxTotalTimeout: 15000})
      if (closed) throw new Error('MCP transport closed during initialization')
      connection.ended = false
      connection.session = session
      return session
    } catch (error) {await client.close(); await transport.close(); throw error}
  }

  async #catalog(server: MCPConfiguration, session: Session, signal: AbortSignal): Promise<Catalog> {
    const revision = session.revision, tools: MCPTool[] = [], cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const result = await session.client.request({method: 'tools/list', params: cursor ? {cursor} : {}}, ListToolsResultSchema, {signal, timeout: 15000, maxTotalTimeout: 15000})
      tools.push(...result.tools)
      if (tools.length > 128 || cursors.size >= 32) throw new Error('MCP catalog exceeds its bounded discovery allowance')
      cursor = result.nextCursor
      if (cursor !== undefined) {if (cursors.has(cursor)) throw new Error('MCP catalog repeats a cursor'); cursors.add(cursor)}
    } while (cursor !== undefined)
    if (revision !== session.revision || new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error('MCP catalog changed during discovery or repeats a Tool name')
    tools.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const description = immutable({server: server.id, connection: session.identity, configuration: address(server),
      tools, permitted: tools.filter(tool => this.#allowed(server, tool.name)).map(tool => tool.name), implementation: session.client.getServerVersion() ?? null})
    if (Buffer.byteLength(JSON.stringify(description)) > 1048576) throw new Error('MCP catalog exceeds 1 MiB')
    return {tools, public: {...description, catalog: address(description)} as Catalog['public']}
  }
  #allowed(server: MCPConfiguration, name: string) {return server.tools.includes('*') || server.tools.includes(name)}
  #refuse(message: string): ToolResult {return {isError: true, content: {error: {type: 'mcp_refusal', message}}}}

  async #http(server: Extract<MCPConfiguration, {transport: 'http'}>, url: string | URL, init?: RequestInit): Promise<Response> {
    const target = new URL(server.url)
    if (new URL(url).href !== target.href) throw new Error('MCP request leaves its configured endpoint')
    const headers = new Headers(init?.headers), values: string[] = []
    for (const entry of server.headers ?? []) {
      const value = entry.secret === undefined ? entry.value! : (await this.#secrets.use(entry.secret, 'mcp:' + target.href)).value
      headers.set(entry.name, value)
      if (entry.secret !== undefined) values.push(value)
    }
    const response = await this.#send(url, {...init, headers, redirect: 'error', signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(60000)])})
    if (!response.body) return response
    const guard = new SecretGuard(values).stream(), decoder = new TextDecoder('utf-8', {fatal: true}), encoder = new TextEncoder()
    let bytes = 0
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({transform(chunk, controller) {
      if ((bytes += chunk.byteLength) > 4 * 1048576) throw new Error('MCP HTTP response exceeds 4 MiB')
      const text = guard.write(decoder.decode(chunk, {stream: true}))
      if (text) controller.enqueue(encoder.encode(text))
    }, flush(controller) {const tail = guard.write(decoder.decode()) + guard.end(); if (tail) controller.enqueue(encoder.encode(tail))}}))
    const received = new Headers(response.headers); received.delete('content-length'); received.delete('content-encoding')
    return new Response(body, {status: response.status, statusText: response.statusText, headers: received})
  }
  async #disconnect(connection: Connection): Promise<void> {
    const session = connection.session
    connection.ended = true
    await session?.client.close()
    if (connection.session === session) delete connection.session
  }
  async close(): Promise<void> {
    this.#closed = true
    this.#lifetime.abort()
    await Promise.all([...this.#tails.values()])
    await Promise.all([...this.#connections.values()].map(connection => this.#disconnect(connection)))
  }
}
