import {address, type Json} from '../../machine/memory/value.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Binding} from '../../machine/control/step.ts'
import {validateInput, type Schema, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import type {ProcessExecutor} from '../../machine/computer.ts'
import {mcpConfiguration, mcpConfigurationSchema, mcpPolicy, type MCPConfiguration, type MCPOptions} from './configuration.ts'
import {MCPConnectionResource} from './resource.ts'
import type {OAuthClient} from '../../adapters/oauth/client.ts'
import {catalogView, type CatalogQuery} from './catalog.ts'
import {mcpOperation} from './operation.ts'
import type {BindingContext} from '../contracts.ts'
export type {MCPConfiguration, MCPOptions} from './configuration.ts'

type Connection = {configuration: MCPConfiguration; dynamic: boolean; resource?: MCPConnectionResource}
type Input = CatalogQuery & {action: 'servers' | 'connect' | 'list' | 'describe' | 'call' | 'disconnect'; server?: string; configuration?: MCPConfiguration; arguments?: string}

const action = (name: Input['action'], properties: Record<string, Schema>, required: string[]): Schema => ({type:'object',
  properties:{action:{const:name},...properties},required:['action',...required],additionalProperties:false})
const server: Schema = {type:'string'}, catalog: Schema = {type:'string'}, remoteTool: Schema = {type:'string'}
const gatewayInput: Schema = {oneOf:[
  action('servers',{},[]),
  action('list',{server,catalog,text:{type:'string',description:'Search Tool names, titles and descriptions; at most 256 bytes.'},
    after:{type:'string',description:'Exact next value from the previous page. Keep text and catalog unchanged.'},
    limit:{type:'integer',minimum:1,maximum:32,description:'Tool summaries per page; defaults to 16.'}},['server']),
  action('describe',{server,catalog,tool:remoteTool},['server','catalog','tool']),
  action('call',{server,catalog,tool:remoteTool,arguments:{type:'string',description:'Complete JSON object text matching the original remote schema. Use "{}" for no fields. Repeated member names are refused. Foreign $ref members remain text data, not machine graph references.'}},['server','catalog','tool','arguments']),
]}
const managementInput: Schema = {oneOf:[
  action('connect',{configuration:mcpConfigurationSchema},['configuration']),
  action('disconnect',{server},['server']),
]}

// Separate task and administration grants share one connection queue.
// Each actual session owns its transport and catalog through MCPConnectionResource.
export class MCPConnections {
  readonly #component: string
  readonly #scope: string | undefined
  get resources(): readonly MCPConnectionResource[] {return Object.freeze([...this.#connections.values()].flatMap(connection => connection.resource ? [connection.resource] : []))}
  readonly version: string
  readonly tool: Tool
  readonly management: Tool
  readonly #connections = new Map<string, Connection>()
  readonly #policy: MCPOptions['connect']
  readonly #computer: ProcessExecutor | undefined
  readonly #secrets: SecretResolver
  readonly #send: typeof fetch
  readonly #authorization: ReadonlyMap<string, OAuthClient>
  readonly #access: Pick<BindingContext, 'state' | 'content'>
  readonly #readOnly: Readonly<Record<string, readonly string[]>>
  readonly #tails = new Map<string, Promise<unknown>>()
  #queued = 0
  #closed = false
  readonly #lifetime = new AbortController()

  // Reading the existing owners never initializes a transport or refreshes a
  // grant. A retained OAuth grant, a live connection and permission to call are
  // separate facts; none establishes provider health, credits or Tool success.
  async observe(signal: AbortSignal): Promise<Json> {
    const connections = []
    for (const {configuration, dynamic, resource} of this.#connections.values()) {
      signal.throwIfAborted()
      const authorization = this.#authorization.get(configuration.id)
      let grant: Json = {kind: 'configured', status: 'unobserved'}
      if (authorization) {
        try {grant = {kind: 'oauth', ...await authorization.inspect()}}
        catch {grant = {kind: 'oauth', status: 'unavailable'}}
      }
      signal.throwIfAborted()
      connections.push({id: configuration.id, transport: configuration.transport, dynamic,
        state: this.#closed ? 'closed' : resource?.connected ? 'connected' : resource ? 'closed' : 'configured',
        authorization: grant, permittedTools: [...configuration.tools]})
    }
    return {connections, scope: 'configured connections and retained authorization; no provider probe; permission names do not grant agent access'}
  }

  scope(id: string, servers: readonly string[]): Binding {
    const held = Object.freeze([...servers])
    if (!id || !held.length || new Set(held).size !== held.length) throw new Error('MCP scope requires distinct configured server IDs')
    const configurations = held.map(name => {
      const connection = this.#connections.get(name)
      if (!connection || connection.dynamic) throw new Error('MCP scope requires a configured connection: ' + name)
      return connection.configuration
    })
    const definition = {...this.tool.definition, name: id,
      description: 'Use only these host-granted MCP connections: ' + held.join(', ') + '. These are the exact server IDs: list the selected server with text matching the requested operation, then copy its exact catalog into describe and call. Use servers only when you need connection policy or state. Discovery preserves original schemas; arguments is complete JSON text. A changed catalog requires new discovery. Connection management is reserved to the host. A lost reply leaves uncertain effects; do not repeat the call merely to obtain a result.'
        + ' list returns bounded Tool summaries; search with text and continue with after plus the original catalog. describe with the exact catalog and tool returns its complete original schema before call.',
      input: gatewayInput}
    definition.description += ' The machine retries qualified transient reads within Control limits and retains original dispatch/results. Stateless HTTP access can reconnect with the same exact catalog and credential grant; uncertain effects are never resubmitted.'
    const execute: Tool['execute'] = async (args, call) => {
      validateInput(definition, args)
      const input = args as Input
      if (input.action !== 'servers' && !held.includes(input.server ?? '')) return this.#refuse('Connection is outside this MCP capability; use action:servers for its admitted server IDs. Nothing was dispatched.')
      const result = await this.tool.execute(args, call)
      if (input.action !== 'servers' || result.isError) return result
      const content = result.content as {servers: {id: string}[]}
      return {isError: false, content: {connect: null, servers: content.servers.filter(server => held.includes(server.id))}}
    }
    return {id, version: address({implementation: 'mcp-scope-v2', component: this.#component, definition, configurations, computer: this.#computer?.version ?? null, secrets: this.#secrets.version,
      recovery: {version: 1, readOnly: this.#readOnly}}),
      tool: {definition, execute, recover: async (args, call) => {
        validateInput(definition, args)
        const input = args as Input
        if (input.action === 'servers') return execute(args, call)
        if (!held.includes(input.server ?? '')) return this.#refuse('Connection is outside this MCP capability; nothing was dispatched')
        return this.tool.recover!(args, call)
      }}}
  }

  constructor(owner: Readonly<{component: string; id?: string; ready?: () => Promise<void>}>, options: MCPOptions, computer: ProcessExecutor | undefined, secrets: SecretResolver, send: typeof fetch,
    access: Pick<BindingContext, 'state' | 'content'>, authorization: ReadonlyMap<string, OAuthClient> = new Map(), readOnly: Readonly<Record<string, readonly string[]>> = {}) {
    const {component} = owner
    if (!component.trim()) throw new Error('MCP connections require their supplying component')
    this.#component = component
    this.#scope = owner.id
    options = mcpPolicy(options)
    for (const configuration of options.servers ?? []) this.#connections.set(configuration.id, {configuration, dynamic: false})
    this.#policy = options.connect
    this.#computer = computer; this.#secrets = secrets; this.#send = send
    this.#authorization = new Map(authorization)
    this.#access = access; this.#readOnly = Object.freeze(Object.fromEntries(Object.entries(readOnly).map(([id, names]) => [id, Object.freeze([...names])])))
    if (!access?.content.retain) throw new Error('Recoverable MCP requires scoped Content retention')
    if (Object.keys(this.#readOnly).some(id => !this.#connections.has(id))) throw new Error('Read-only qualification requires an original configured MCP connection')
    this.version = address({implementation: 'mcp-connections-v4', component, scope: owner.id ?? null, options, computer: computer?.version ?? null, secrets: secrets.version,
      readOnly: this.#readOnly})
    const definition: ToolDefinition = {name: component + '.gateway', title: 'MCP tools', description: 'Use configured MCP servers through original Tool contracts. Start with servers, then list a server: it returns bounded summaries, permitted flags and a complete-catalog token. Search with text; continue using next as after and the same text/catalog. Use describe with catalog and tool for one complete original schema before call. arguments is complete JSON text. A changed catalog requires fresh discovery and a new choice. Login, descriptions and annotations grant no operations. A lost response leaves uncertain effects; do not replay. Connection administration requires its separate Tool and host policy. No sampling, elicitation, automatic installation or remote UI authority is granted. Control retries transient discovery and supplying-component-qualified reads. Original dispatch and replies are retained. Configured stateless HTTP connections recover against the same exact catalog and grant. Server annotations alone never authorize effect replay.',
      input: gatewayInput, output: {type:'object'}}
    const management: ToolDefinition = {name: component + '.manage', title: 'Manage MCP connections', description:'Connect or disconnect an MCP server under the host\'s explicit connection policy. This is separate from ordinary catalog discovery and Tool calling. connect requires a complete configuration and an unused server ID; disconnect closes only the identified connection. Admission may launch a process or contact a server. Lost responses leave uncertain effects; do not replay to obtain confirmation.',input:managementInput,output:{type:'object'}}
    const execute: Tool['execute'] = async (args, call) => {
      const input = args as Input
      call.signal.throwIfAborted()
      if (this.#closed) return this.#refuse('MCP owner is closed; nothing was dispatched')
      if (input.action === 'servers') return {isError: false, content: {connect: this.#policy ?? null, servers: [...this.#connections.values()].map(({configuration: server, dynamic, resource}) =>
        ({id: server.id, transport: server.transport, tools: [...server.tools], dynamic, state: resource?.connected ? 'connected' : resource ? 'closed' : 'configured'}))}}
      let proposed: MCPConfiguration | undefined
      if (input.action === 'connect') {
        try {proposed = mcpConfiguration(input.configuration)}
        catch (error) {return this.#refuse(error instanceof Error ? error.message : 'Invalid connection configuration')}
        if (!this.#policy?.transports.includes(proposed.transport) || proposed.tools.some(name => !this.#policy!.tools.includes('*') && !this.#policy!.tools.includes(name)))
          return this.#refuse('Connection is outside the host connect grant; no server was started or contacted. Read action:servers for permitted transports and tool names.')
      }
      const id = proposed?.id ?? input.server ?? ''
      if (!id || !proposed && !this.#connections.has(id)) return this.#refuse('Unknown MCP server; use action:servers for available IDs and connection policy')
      if (this.#queued >= 8) return {...this.#refuse('MCP admission capacity reached; nothing was dispatched'),
        retry: {kind: 'transient' as const}}
      this.#queued++
      const operation = (this.#tails.get(id) ?? Promise.resolve()).then(async () => {
        const admission = AbortSignal.any([call.signal, this.#lifetime.signal])
        const signal = AbortSignal.any([admission, AbortSignal.timeout(60000)])
        signal.throwIfAborted()
        if (this.#closed) return this.#refuse('MCP owner is closed; nothing was dispatched')
        if (proposed) {
          if (this.#connections.has(id)) return this.#refuse('MCP server ID is already held; disconnect it before selecting a replacement')
          if (this.#connections.size >= 16) return this.#refuse('MCP connection capacity reached; disconnect a dynamic connection before admitting another')
          this.#connections.set(id, {configuration: proposed, dynamic: true})
        }
        const connection = this.#connections.get(id)
        if (!connection) return this.#refuse('MCP connection ended while this operation was waiting; nothing was dispatched')
        if (input.action === 'disconnect') {await connection.resource?.close(); if (connection.dynamic) this.#connections.delete(id); return {isError: false, content: {server: id, disconnected: true}}}
        const readOnly = Object.hasOwn(this.#readOnly, id) && this.#readOnly[id]!.includes(input.tool ?? '')
        const perform = async (dispatch?: () => Promise<void>): Promise<ToolResult> => {
          if (call.attempt && connection.configuration.transport === 'stdio' && !connection.resource?.connected)
            return this.#refuse('The original MCP process is unavailable; a retry cannot launch its replacement')
          if (input.action === 'call' && !connection.resource?.connected && !(!connection.dynamic && connection.configuration.transport === 'http')) return this.#refuse('MCP connection is no longer open; no server was restarted and no Tool was dispatched. Rediscover a configured server, or explicitly disconnect and connect a dynamic server, before selecting a new catalog.')
          let resource: MCPConnectionResource
          try {
            // Check a supplying profile's service before external access. A
            // retained original reply bypasses this path without activation.
            await owner.ready?.()
            signal.throwIfAborted()
            resource = await this.#connect(connection, signal)
            if (input.action === 'list' || input.action === 'connect' || input.action === 'describe') {
              const catalog = await resource.discover(signal)
              let view: Json
              try {view = catalogView(catalog, input)}
              catch (error) {return this.#refuse(error instanceof Error ? error.message : 'Invalid MCP catalog query')}
              return {isError: false, content: {parts: [{text: JSON.stringify(view)}]}}
            }
          } catch (error) {
            const retry = await connection.resource?.failure(error, signal, admission)
            // A failed local launch/dynamic connection has no restart contract.
            if (retry && input.action !== 'connect' && (connection.resource?.connected || !connection.dynamic && connection.configuration.transport === 'http')) return retry
            await connection.resource?.close(); return this.#refuse('MCP discovery failed before Tool dispatch: ' + (error instanceof Error ? error.message : 'unknown transport failure') + '. No requested Tool was called; program startup or protocol initialization may already have occurred. Inspect the connection before explicitly disconnecting or reconnecting.')
          }
          return resource.call(input, signal, dispatch, readOnly, admission)
        }
        if (input.action !== 'call') return perform()
        const result = await mcpOperation(this.#access, this.version, input as Json, {...call, signal: admission}, readOnly, perform)
        if (!result) throw new Error('Original MCP dispatch has no retained reply; effects may have occurred. The machine will not repeat this effect.')
        return result
      })
      const tail = operation.finally(() => {this.#queued--})
      const settled = tail.catch(() => {})
      this.#tails.set(id, settled)
      void settled.then(() => {if (this.#tails.get(id) === settled) this.#tails.delete(id)})
      return tail
    }
    this.management = {definition: management, execute: (args, call) => {validateInput(management,args); return execute(args,call)}}
    this.tool = {definition, execute: (args, call) => {validateInput(definition,args); return execute(args,call)}, recover: async (args, call) => {
      validateInput(definition,args)
      const input = args as Input
      if (input.action === 'servers' || input.action === 'call') return this.tool.execute(args, call)
      const connection = this.#connections.get(input.server ?? '')
      if (['list', 'describe'].includes(input.action) && connection && !connection.dynamic && connection.configuration.transport === 'http') return this.tool.execute(args, call)
      return undefined
    }}
  }

  async #connect(connection: Connection, signal: AbortSignal): Promise<MCPConnectionResource> {
    if (connection.resource?.connected) return connection.resource
    if (connection.dynamic && connection.resource) throw new Error('Dynamic connection ended; it cannot be restarted by list or call')
    // Retain the original owner until cleanup is confirmed. Rediscovery cannot
    // overwrite the only handle to an old process or protocol transport.
    await connection.resource?.close()
    const id = this.#scope ? this.#scope + '.' + connection.configuration.id : connection.configuration.id
    const resource = connection.resource = new MCPConnectionResource(this.#component, id, connection.configuration, this.#computer, this.#secrets, this.#send,
      this.#authorization.get(connection.configuration.id), {reconnect: !connection.dynamic})
    return resource.open(signal)
  }
  #refuse(message: string): ToolResult {return {isError: true, content: {error: {type: 'mcp_refusal', message}}}}
  async close(): Promise<void> {
    this.#closed = true
    this.#lifetime.abort()
    await Promise.all([...this.#tails.values()])
    const results = await Promise.allSettled(this.resources.map(resource => resource.close()))
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'MCP connection cleanup is unconfirmed')
  }
}
