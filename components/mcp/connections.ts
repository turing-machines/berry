import type {Clock} from '../../machine/control/clock.ts'
import type {HostChannel} from '../../server/channel.ts'
import {address, encode, immutable, type Json} from '../../machine/memory/value.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Binding} from '../../machine/control/step.ts'
import {validateInput, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import type {Services} from '../../machine/services.ts'
import {isObject} from '../../utils/object.ts'
import {Semaphore} from '../../utils/semaphore.ts'
import {mcpConfiguration, mcpConfigurationSchema, mcpPolicy, type MCPConfiguration, type MCPOptions} from './configuration.ts'
import {MCPConnectionResource, MCPUncertain, mcpToolDefinition, mcpModelVisible} from './resource.ts'
import type {OAuthClient} from '../../adapters/oauth/client.ts'
import {mcpOperation} from './operation.ts'
import {mcpContent} from './content.ts'
import type {BindingContext} from '../contracts.ts'
export type {MCPConfiguration, MCPOptions} from './configuration.ts'

type Connection = {configuration: MCPConfiguration; dynamic: boolean; request?: string; resource?: MCPConnectionResource; opening?: Promise<MCPConnectionResource>; initial?: Promise<void>; error?: string; service?: string; unwatch?: () => void; incarnation?: number; maintenance?: Promise<void>}
type Selection = {server: string; tool: string; catalog: string}

// Component configuration owns connections. Native selects
// ready original contracts locally; models do not operate the MCP protocol.
export class MCPConnections {
  readonly #owner: Readonly<{component: string; id?: string; componentVersion?: number; ready?: () => Promise<void>; service?: () => Promise<{services: Services; id: string}>}>
  readonly version: string
  readonly tool: Tool
  readonly #connections = new Map<string, Connection>()
  readonly #policy: MCPOptions['connect']
  readonly #services: (() => Services) | undefined
  readonly #secrets: SecretResolver
  readonly #send: typeof fetch
  readonly #authorization: ReadonlyMap<string, OAuthClient>
  readonly #access: Pick<BindingContext, 'state' | 'content'>
  readonly #readOnly: Readonly<Record<string, readonly string[]>>
  readonly #barriers = new Map<string, Promise<unknown>>()
  readonly #readers = new Map<string, Set<Promise<unknown>>>()
  readonly #operations = new Set<Promise<unknown>>()
  // At most eight logical requests run at once; one beyond them waits for a
  // permit in arrival order, so a batch of parallel calls completes.
  readonly #requests = new Semaphore(8)
  readonly #lifetime = new AbortController()
  #closed = false

  get resources(): readonly MCPConnectionResource[] {return [...this.#connections.values()].flatMap(connection => connection.resource ? [connection.resource] : [])}
  async observe(signal: AbortSignal): Promise<Json> {
    const connections = []
    for (const {configuration, dynamic, resource, opening, error} of this.#connections.values()) {
      signal.throwIfAborted()
      const authorization = this.#authorization.get(configuration.id)
      let grant: Json = {kind: 'configured', status: 'unobserved'}
      if (authorization) {
        try {grant = {kind: 'oauth', ...await authorization.inspect()}}
        catch {grant = {kind: 'oauth', status: 'unavailable'}}
      }
      connections.push({id: configuration.id, transport: configuration.transport, dynamic,
        state: this.#closed ? 'closed' : resource?.catalog ? 'ready' : opening ? 'connecting' : error || resource ? 'unavailable' : 'configured',
        authorization: grant, permittedTools: [...configuration.tools], tools: resource?.catalog?.tools.length ?? 0,
        ...(error ? {reason: error} : {})})
    }
    return {connections, scope: 'existing connection and authorization observations; no provider probe or permission grant'}
  }

  constructor(owner: Readonly<{component: string; id?: string; componentVersion?: number; ready?: () => Promise<void>; service?: () => Promise<{services: Services; id: string}>}>, options: MCPOptions,
    services: (() => Services) | undefined, secrets: SecretResolver, send: typeof fetch, access: Pick<BindingContext, 'state' | 'content'>,
    authorization: ReadonlyMap<string, OAuthClient> = new Map(), readOnly: Readonly<Record<string, readonly string[]>> = {}) {
    if (!owner.component.trim() || !access?.content.retain) throw new Error('MCP requires an owner and scoped State/Content retention')
    this.#owner = owner; options = mcpPolicy(options)
    for (const configuration of options.servers ?? []) this.#connections.set(configuration.id, {configuration, dynamic: false})
    this.#policy = options.connect; this.#services = services; this.#secrets = secrets; this.#send = send; this.#access = access
    this.#authorization = new Map(authorization); this.#readOnly = immutable(readOnly)
    if (Object.keys(readOnly).some(id => !this.#connections.has(id))) throw new Error('Read-only qualification requires a configured MCP connection')
    this.version = address({implementation: 'mcp-tools-v3', component: owner.component, scope: owner.id ?? null,
      options, secrets: secrets.version, readOnly})
    const definition: ToolDefinition = {name: this.#owner.component + '.manage', description: 'Manage explicitly permitted MCP connections. Configured connections initialize with their component. refresh renews the local catalog for the next Tool selection. Connection management never repeats a provider operation.',
      input: {type: 'object', properties: {action: {type: 'string', enum: ['servers', 'connect', 'disconnect', 'refresh']}, server: {type: 'string'}, configuration: mcpConfigurationSchema}, required: ['action'], additionalProperties: false}, output: {type: 'object'}}
    this.tool = {definition, execute: async (args, call) => {
      validateInput(definition, args); call.signal.throwIfAborted()
      const input = args as {action: string; server?: string; configuration?: MCPConfiguration}
      if (input.action === 'servers') return {isError: false, content: await this.observe(call.signal)}
      const proposed = input.action === 'connect' ? mcpConfiguration(input.configuration) : undefined
      if (input.configuration !== undefined && !proposed) return this.#refuse('configuration belongs only to connect')
      if (proposed && (!this.#policy?.transports.includes(proposed.transport) || proposed.tools.some(name => !this.#policy!.tools.includes('*') && !this.#policy!.tools.includes(name))))
        return this.#refuse('Connection is outside the host connect grant; nothing was started or contacted')
      const id = proposed?.id ?? input.server ?? ''
      return this.#schedule(id, false, call.signal, async signal => {
        if (proposed) {
          if (this.#connections.has(id) || this.#connections.size >= 16) return this.#refuse('Connection identity is already held or capacity is exhausted')
          this.#connections.set(id, {configuration: proposed, dynamic: true, request: call.attempt?.id ?? call.id})
        }
        const connection = this.#connections.get(id)
        if (!connection) return this.#refuse('Unknown MCP connection')
        if (input.action === 'disconnect') {
          if (!connection.dynamic) return this.#refuse('Disable configured connections through component settings')
          await connection.resource?.close(); if (connection.service) await this.#services?.().stop(connection.service); this.#connections.delete(id)
          return {isError: false, content: {server: id, disconnected: true}}
        }
        try {await this.#refresh(connection, signal); return {isError: false, content: {server: id, ready: true}}}
        catch (error) {return this.#failure(connection, error, signal, call.signal)}
      })
    }}
  }

  channel(clock: Clock): HostChannel {
    const owner = this
    return {name: 'mcp-connections-' + address([this.#owner.component, this.#owner.id ?? null]).slice(7, 31),
      open: () => owner.open(), read: signal => owner.observe(signal),
      send: async (input, signal) => {
        if (!isObject(input) || input.action !== 'refresh' || typeof input.server !== 'string' || Object.keys(input).length !== 2) throw new Error('Expected an exact connection refresh')
        signal.throwIfAborted(); await owner.refresh(input.server); return owner.observe(signal)
      },
      async *subscribe(signal) {let previous = ''; for (;;) {const value = await owner.observe(signal), encoded = encode(value); if (encoded !== previous) {previous = encoded; yield value} await clock.wait(1000, signal)}},
    }
  }
  scope(id: string, servers: readonly string[], dynamic = false): Binding {
    const held = Object.freeze([...servers])
    const includes = (server: string) => held.includes(server) || dynamic && this.#connections.get(server)?.dynamic === true && !!this.#policy
    if (!id || new Set(held).size !== held.length || held.some(name => !this.#connections.has(name))) throw new Error('MCP scope requires configured server IDs')
    const version = address({implementation: 'mcp-tools-v3', component: this.#owner.component, scope: this.#owner.id ?? null, id,
      servers: held.map(server => this.#connections.get(server)!.configuration), secrets: this.#secrets.version,
      readOnly: Object.fromEntries(held.map(server => [server, this.#readOnly[server] ?? []])), ...(dynamic ? {connect: this.#policy ?? null} : {})})
    const definition: ToolDefinition = {name: id, description: 'Permitted provider operations are available directly with their original argument schemas. Account connection and agent permission are independent.', input: {type: 'object', additionalProperties: false}, output: {type: 'object'}}
    const tool: Tool = {definition, execute: async () => this.#refuse('Invoke an offered provider operation'), catalog: {
      ready: async () => {
        await Promise.all([...this.#connections].filter(([server, connection]) => includes(server) && connection.configuration.tools.length)
          .map(([, connection]) => connection.initial))
        this.#lifetime.signal.throwIfAborted()
      },
      list: () => [...this.#connections.keys()].filter(includes).flatMap(server => {
        const connection = this.#connections.get(server)!, catalog = connection.resource?.catalog
        return catalog?.tools.filter(tool => mcpModelVisible(tool) && (connection.configuration.tools.includes('*') || connection.configuration.tools.includes(tool.name))).map(tool => ({
          name: server + '/' + tool.name, selection: encode({server, tool: tool.name, catalog: catalog.contracts[tool.name]!}),
          definition: mcpToolDefinition(tool)})) ?? []
      }),
      resolve: (key, selected) => {
        let value: unknown
        try {value = JSON.parse(key)} catch {return undefined}
        if (!isObject(value) || Object.keys(value).sort().join(',') !== 'catalog,server,tool' || typeof value.server !== 'string' || !includes(value.server)
          || typeof value.tool !== 'string' || !value.tool || typeof value.catalog !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value.catalog)
          || !selected.input?.document) return undefined
        const selection = value as Selection
        const invoke = async (args: unknown, call: Parameters<Tool['execute']>[1]) => {
          validateInput(selected, args)
          const readOnly = this.#readOnly[selection.server]?.includes(selection.tool) === true
          // The selected contract is part of the receipt identity. Recovering a
          // completed result never needs to reconnect, refresh or start a process.
          return this.#schedule(selection.server, readOnly, call.signal, async (signal, release) => {
            const input = {...selection, arguments: args as Record<string, Json>}
            const result = await mcpOperation(this.#access, address({version, key, selected}), input, call, readOnly, async (dispatch, continuation) => {
              const connection = this.#connections.get(selection.server)
              if (!connection) return this.#refuse('Original MCP connection is unavailable')
              try {
                const resource = await this.#connect(connection)
                if (continuation.task) release()
                return await resource.call(input, signal, dispatch, readOnly, call.signal, selected, {...continuation,
                  accept: async task => {await continuation.accept(task); release()},
                })
              } catch (error) {return this.#failure(connection, error, signal, call.signal)}
            })
            if (!result) throw new MCPUncertain('Original MCP dispatch has no retained reply; effects may have occurred. No automatic replay was attempted.')
            const {result: projected, attachments} = mcpContent(result, call.output)
            if (call.port && attachments.length)
              await call.port.emit({id: call.id + '/attachments', kind: 'message', content: {parts: attachments}})
            return projected
          })
        }
        return {definition: selected, execute: invoke, recover: invoke}
      },
    }}
    return {id, version, tool, port: {input: false, output: true, limits: {messages: 1, bytes: 8388608, pending: 1}}}
  }

  // Component activation and authorization completion prepare connections, not
  // agent inference. Failure remains observable without disabling account UI.
  async open(transport?: MCPConfiguration['transport']): Promise<void> {
    await Promise.all([...this.#connections.values()].filter(connection => !connection.dynamic
      && (transport === undefined || connection.configuration.transport === transport)).map(connection => connection.initial ??= (async () => {
      try {await (await this.#connect(connection)).discover(this.#lifetime.signal); delete connection.error}
      catch (error) {connection.error = error instanceof Error ? error.message : 'MCP connection is unavailable'}
    })()))
  }
  async refresh(id: string): Promise<void> {
    return this.#renew(id, false)
  }
  // Credential/session replacement is distinct from tools/list refresh.
  async reconnect(id: string): Promise<void> {
    return this.#renew(id, true)
  }
  async #refresh(connection: Connection, signal: AbortSignal): Promise<void> {
    const resource = await this.#connect(connection)
    resource.invalidate()
    await resource.discover(signal)
    delete connection.error
  }
  async #renew(id: string, replace: boolean): Promise<void> {
    const connection = this.#connections.get(id)
    if (!connection) throw new Error('Unknown MCP connection')
    await this.#schedule(id, false, this.#lifetime.signal, async signal => {
      if (replace) {await connection.resource?.close(); delete connection.resource}
      try {await this.#refresh(connection, signal)}
      catch (error) {connection.error = error instanceof Error ? error.message : 'MCP connection is unavailable'}
      return {isError: !!connection.error, content: {server: id}}
    })
  }
  #connect(connection: Connection): Promise<MCPConnectionResource> {
    if (this.#closed) return Promise.reject(new Error('MCP owner is closed'))
    if (connection.resource?.connected) return Promise.resolve(connection.resource)
    if (connection.opening) return connection.opening
    return connection.opening = (async () => {
      if (connection.dynamic && connection.resource) throw new Error('Dynamic connection ended; explicitly disconnect before replacement')
      await connection.resource?.close(); if (connection.configuration.transport !== 'stdio') await this.#owner.ready?.()
      this.#lifetime.signal.throwIfAborted()
      const id = this.#owner.id ? this.#owner.id + '.' + connection.configuration.id : connection.configuration.id
      const resource = connection.resource = new MCPConnectionResource(this.#owner.component, id, connection.configuration, connection.configuration.transport === 'stdio' ? signal => this.#process(connection, signal) : undefined, this.#secrets, this.#send,
        this.#authorization.get(connection.configuration.id), {reconnect: !connection.dynamic})
      return resource.open(AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(30000)]))
    })().finally(() => {delete connection.opening})
  }
  async #process(connection: Connection, signal: AbortSignal) {
    if ((!this.#services && !this.#owner.service) || connection.configuration.transport !== 'stdio') throw new Error('MCP stdio requires Services from its Computer dependency')
    const managed = connection.configuration.service ? await this.#owner.service?.() : undefined
    if (connection.configuration.service && !managed) throw new Error('The declared component service is unavailable')
    const services = managed?.services ?? this.#services!(), {id, transport: _, tools: __, ...configuration} = connection.configuration
    const name = this.#owner.component + ':' + (this.#owner.id ? this.#owner.id + ':' : '') + id
    const component = this.#owner.componentVersion === undefined ? undefined : {id: this.#owner.component, version: this.#owner.componentVersion}
    // A connection opened by one call is a temporary use; a configured one is a service.
    const record = managed ? (await services.record(managed.id))! : await services.start(name, 'process', {name, ...configuration},
      'component:' + address({owner: this.#owner.component, scope: this.#owner.id ?? null, version: component?.version ?? null, server: connection.configuration, ...(connection.request ? {request: connection.request} : {})}),
      signal, undefined, component, undefined, undefined, connection.dynamic)
    if (!record) throw new Error('Original component service is unavailable')
    connection.service = record.id
    if (!connection.dynamic && !connection.unwatch) {
      let changed = false
      connection.unwatch = services.watch(observed => {
        if (observed.id !== connection.service || observed.status !== 'running' || this.#closed
          || (observed.incarnation ?? 0) === connection.incarnation) return
        changed = true
        if (connection.maintenance) return
        connection.maintenance = (async () => {
          try {
            while (changed && !this.#closed) {
              changed = false
              await connection.opening?.catch(() => {})
              // Opening may already have acquired this incarnation. Observe
              // the service's latest fact; never tear down that new session.
              const current = await services.record(connection.service!)
              if (current?.status !== 'running' || (current.incarnation ?? 0) === connection.incarnation && connection.resource?.connected) continue
              await connection.resource?.close(); delete connection.resource
              await (await this.#connect(connection)).discover(this.#lifetime.signal)
              delete connection.error
            }
          } catch (error) {connection.error = error instanceof Error ? error.message : 'MCP connection is unavailable'}
          finally {delete connection.maintenance}
        })()
      })
    }
    const lease = await services.io(record.id, signal, 'fresh')
    connection.incarnation = lease.incarnation
    return lease
  }
  #schedule(id: string, readOnly: boolean, admission: AbortSignal, run: (signal: AbortSignal, release: () => void) => Promise<ToolResult>): Promise<ToolResult> {
    if (this.#closed) return Promise.resolve(this.#refuse('MCP owner is closed'))
    const predecessors = [this.#barriers.get(id), ...(!readOnly ? this.#readers.get(id) ?? [] : [])]
    // Each protocol request has a transport deadline. Control owns the whole
    // call's deadline; a durable remote task can legitimately outlive a request.
    const signal = AbortSignal.any([admission, this.#lifetime.signal])
    const gate = Promise.withResolvers<void>()
    const operation = Promise.all(predecessors).then(async () => {
      signal.throwIfAborted()
      // Cancellation or close while waiting for a permit dispatches nothing.
      const release = await this.#requests.acquire(signal).catch(() => undefined)
      if (!release) return this.#refuse(this.#closed ? 'MCP owner is closed' : 'MCP request was cancelled while waiting for capacity; nothing was dispatched')
      try {return await run(signal, gate.resolve)} finally {release()}
    })
    const settled = operation.then(() => {}, () => {})
    void settled.then(gate.resolve)
    this.#operations.add(settled)
    if (readOnly) {
      const readers = this.#readers.get(id) ?? new Set(); this.#readers.set(id, readers); readers.add(gate.promise)
    } else this.#barriers.set(id, gate.promise)
    void settled.then(() => this.#operations.delete(settled))
    // Task acceptance releases server dispatch ordering, while the logical call
    // still occupies capacity and belongs to this owner's joined lifetime.
    void gate.promise.then(() => {
      this.#readers.get(id)?.delete(gate.promise)
      if (this.#barriers.get(id) === gate.promise) this.#barriers.delete(id)
    })
    return operation
  }
  async #failure(connection: Connection, error: unknown, signal: AbortSignal, admission: AbortSignal): Promise<ToolResult> {
    const retry = await connection.resource?.failure(error, signal, admission)
    if (retry) return retry
    // Do not turn a dispatched uncertain effect into a retry or a refusal.
    if (error instanceof MCPUncertain) throw error
    return this.#refuse(error instanceof Error ? error.message : 'MCP connection is unavailable')
  }
  #refuse(message: string): ToolResult {return {isError: true, content: {error: {type: 'mcp_refusal', message}}}}
  async close(): Promise<void> {
    this.#closed = true; this.#lifetime.abort()
    for (const connection of this.#connections.values()) connection.unwatch?.()
    // Cancel every admitted acquisition before joining opening or operations
    // that may be waiting on it. Each resource still joins its exact use.
    const results = await Promise.allSettled([...this.resources.map(resource => resource.close()), ...this.#operations,
      ...[...this.#connections.values()].flatMap(connection => [connection.opening?.catch(() => {}), connection.initial, connection.maintenance].filter((value): value is Promise<void | MCPConnectionResource> => !!value))])
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    // Transport release joins its exact process use. Services owns shutdown
    // and restart; dynamic connections were admitted as temporary uses.
    // A second management stop here can address an already closed Services owner.
    if (errors.length) throw new AggregateError(errors, 'MCP connection cleanup is unconfirmed')
  }
}
