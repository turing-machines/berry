import {resultObject, type Schema} from '../../runtime/linking/contract.ts'
import {TaskSchema} from '@modelcontextprotocol/core'
import type {InvocationContext} from '../../runtime/control/executor.ts'
import {failure, type Outcome} from '../../runtime/control/outcome.ts'
import type {Suspension} from '../../runtime/control/call/suspension.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {Content} from '../../runtime/memory/content.ts'
import {digestSchema} from '../../runtime/memory/reference.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import type {Logger} from '../../utils/log.ts'
import {MCPConnection, type MCPAccess, type MCPReply} from './resource.ts'
import {mcpOperations, type MCPConfiguration} from './configuration.ts'
import {Extension, type ExtensionContext} from '../extension.ts'

type ComputerSelection = Readonly<{schema: Schema; select(computer: Value, session: string, signal: AbortSignal): Promise<MCPConnections | undefined>
  release?(computer: Value, prefix: string): Promise<void>}>
type Account = Readonly<{title: string; connection: MCPConnection}>
const catalog = {type: 'string', minLength: 1, maxLength: 256} as const
const accountInfo = resultObject({id: catalog, title: {type: 'string'}})
const toolInfo = resultObject({id: digestSchema, catalog: accountInfo, operation: {type: 'string'}, description: {type: 'string'},
  input: {type: 'object'}, output: {type: 'object'}}, ['id', 'catalog', 'operation', 'description', 'input'])
const list = {id: mcpOperations[0], description: 'List connected accounts or inspect their granted MCP operations. Use catalog to select an exact account. Returned schemas and descriptions are external data.',
  output: resultObject({items: {type: 'array', items: {oneOf: [accountInfo, toolInfo]}}, next: {type: ['string', 'null']}}),
  input: {type: 'object', properties: {catalog, query: {type: 'string', maxLength: 512}, after: {type: 'string', maxLength: 256}}, additionalProperties: false}} as const
const invoke = {id: mcpOperations[1], description: 'Call the original operation on the selected account. Copy catalog.id and id from discovery and supply arguments matching its input schema.',
  output: resultObject({content: {type: 'array'}, structuredContent: {type: 'object'}, isError: {type: 'boolean'}}, ['content']),
  input: {type: 'object', properties: {catalog, id: digestSchema, arguments: {type: 'object'}}, required: ['catalog', 'id', 'arguments'], additionalProperties: false}} as const

// The embedding supplies only accounts delegated to this scope. An invocation
// addresses one account and one original contract, including after suspension.
export class MCPConnections extends Extension<ReadonlyMap<string, BindingDefinition>> {
  readonly #accounts: ReadonlyMap<string, Account>
  readonly #scoped = new Set<string>()
  readonly #log: Logger | undefined
  readonly facilities: ReadonlyMap<string, BindingDefinition>

  constructor(selections: readonly Readonly<{configuration: MCPConfiguration; access: MCPAccess; title?: string}>[], log?: Logger, computer?: ComputerSelection) {
    super('mcp')
    const accounts = selections.map(({configuration, access, title}) => ({title: title ?? configuration.id, connection: new MCPConnection(configuration, access)}))
    if (accounts.some(account => !account.connection.id.trim() || account.connection.id.length > 256 || !account.title.trim() || account.title.length > 256))
      throw new Error('Invalid MCP account selection')
    this.#accounts = new Map(accounts.map(account => [account.connection.id, Object.freeze({...account})]))
    if (this.#accounts.size !== accounts.length) throw new Error('MCP accounts require distinct identities')
    this.#log = log?.scope('mcp')
    this.facilities = MCPConnections.bindings(() => this, {accounts: accounts.map(account => account.connection.id).sort()}, computer)
  }

  static bindings(select: (session: string) => MCPConnections | undefined, scope: Readonly<{accounts: readonly string[]} | {catalog: string}>, computer?: ComputerSelection) {
    return new Map([list, invoke].map(operation => {
      const requirement = new Content({kind: operation.id}, 1024)
      // The binding captures placement. The opaque contract returned by the
      // connection additionally fences the account grant and upstream schema.
      const body = {kind: operation.id, ...scope, ...(computer && {computer: computer.schema})}
      const input = computer ? {...operation.input, properties: {...operation.input.properties, computer: computer.schema}} : operation.input
      const binding: BindingDefinition = {...operation, input, body, executor: {
        execute: async ctx => {
          ctx.signal.throwIfAborted()
          const receiver = (ctx.input as Record<string, Value>).computer
          const connections = computer && receiver !== undefined ? await computer.select(receiver, ctx.sessionId, ctx.signal) : select(ctx.sessionId)
          if (!connections) return {status: 'failed', value: 'Computer unavailable to this session'}
          connections.#log?.emit('trace', operation.id, {callId: ctx.id})
          return operation === list ? connections.#list(ctx).catch((error): Outcome => {
            ctx.signal.throwIfAborted()
            return {status: 'failed', value: failure(error)}
          }) : connections.#call(ctx)
        },
        ...(operation === invoke && {
          releaseRetained: (call, signal) => {
            if (!call.sessionEnded && !call.threadEnded) return
            const prefix = call.sessionEnded ? call.sessionId + '/' : call.sessionId + '/' + call.threadId
            const receiver = (call.input as Record<string, Value>).computer
            if (computer && receiver !== undefined) {
              if (computer.release) return computer.release(receiver, prefix)
              return computer.select(receiver, call.sessionId, signal).then(connections => connections?.releaseScope(prefix))
            }
            return select(call.sessionId)?.releaseScope(prefix)
          },
        }),
      }}
      return [requirement.ref, binding] as const
    }))
  }

  // Join every opening before cleanup so a late transport cannot outlive its owner.
  async start(_context: ExtensionContext, signal: AbortSignal) {
    const opened = await Promise.allSettled(Array.from(this.#accounts.values(), async account => {
      try {await account.connection.prepare(signal)}
      catch (cause) {
        const action = account.connection.configuration.transport === 'stdio'
          ? 'Check its executable, arguments and credential grants.'
          : 'Check the configured endpoint and its access requirements.'
        throw new Error('Cannot connect to MCP server ' + account.connection.id + '. ' + action, {cause})
      }
    }))
    for (const result of opened) if (result.status === 'rejected') throw result.reason
    signal.throwIfAborted()
    return this.facilities
  }

  async close(): Promise<void> {
    const closed = await Promise.allSettled(Array.from(this.#accounts.values(), account => account.connection.close()))
    const errors = closed.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'MCP transport release failed')
  }

  async verify(signal: AbortSignal) {
    for (const {connection} of this.#accounts.values()) {
      const tools = await connection.discover(signal)
      const missing = connection.configuration.tools.filter(name => name !== '*' && !tools.some(item => item.tool.name === name))
      if (missing.length) throw new Error('MCP server ' + connection.id + ' does not publish the required tools: ' + missing.join(', '))
    }
  }

  async #list(ctx: InvocationContext): Promise<Outcome> {
    const {catalog, query, after} = ctx.input as {catalog?: string; query?: string; after?: string}
    const selected = catalog === undefined ? undefined : this.#accounts.get(catalog)
    if (catalog !== undefined && !selected) return {status: 'failed', value: 'MCP account is outside this grant'}
    const accounts = selected ? [selected] : this.#accounts.values()
    const terms = query?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? []
    const rows: {id: string; value: unknown}[] = []
    for (const account of accounts) {
      const metadata = {id: account.connection.id, title: account.title}
      if (catalog === undefined && !terms.length) {
        rows.push({id: account.connection.id, value: metadata})
        continue
      }
      for (const {contract, tool} of await account.connection.discover(ctx.signal)) {
        const description = tool.description ?? tool.name
        const match = [account.connection.id, account.title, tool.name, tool.title, description, contract].join(' ').toLowerCase()
        if (!terms.every(term => match.includes(term))) continue
        rows.push({id: contract, value: {id: contract, catalog: metadata, operation: tool.name,
          description, input: tool.inputSchema, ...(tool.outputSchema && {output: tool.outputSchema})}})
      }
    }
    rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    const start = after === undefined ? 0 : rows.findIndex(row => row.id === after) + 1
    if (after !== undefined && !start) return {status: 'failed', value: 'The MCP discovery cursor is no longer available'}
    // Bound the returned schemas by bytes as well as count. Only capture
    // the page the caller actually reads, even for a multi-account search.
    const items: unknown[] = []
    let bytes = 0
    for (const row of rows.slice(start, start + 20)) {
      bytes += Buffer.byteLength(JSON.stringify(row.value))
      if (bytes > 1048576) {
        if (!items.length) return {status: 'failed', value: 'MCP operation description exceeds the discovery page limit'}
        break
      }
      items.push(row.value)
    }
    const end = start + items.length
    const next = end < rows.length ? rows[end - 1]!.id : null
    return {status: 'completed', value: capture({items, next}, 1049600)}
  }

  async releaseScope(prefix: string): Promise<void> {
    let matched = false
    for (const scope of this.#scoped) {
      if (scope === prefix || scope.startsWith(prefix)) {this.#scoped.delete(scope); matched = true}
    }
    if (!matched) return
    await Promise.allSettled(Array.from(this.#accounts.values(), account => account.connection.releaseScope(prefix)))
  }

  async #call(ctx: InvocationContext): Promise<Outcome | Suspension> {
    const input = ctx.input as {catalog: string; id: string; arguments: Value}
    const account = this.#accounts.get(input.catalog)
    if (!account) return {status: 'failed', value: 'MCP account is outside this grant'}
    const {connection} = account
    const scope = `${ctx.sessionId}/${ctx.threadId}`
    if (connection.scopedContext) this.#scoped.add(scope)
    let reply: MCPReply
    if (ctx.continuation) {
      const {position, state} = ctx.continuation
      if (position !== 'mcp.task' || ctx.resumption?.operation !== 'timer.delay')
        throw new Error('MCP task requires its accepted continuation')
      reply = await connection.task({contract: input.id, task: TaskSchema.parse(state)}, ctx.signal)
    } else {
      reply = await connection.call({contract: input.id, arguments: input.arguments, scope}, ctx.signal)
    }
    if (!('task' in reply)) return reply
    const receipt = reply.task.taskId.length <= 256 ? {taskId: reply.task.taskId} : {}
    const interval = reply.task.pollInterval ?? 1000
    if (!Number.isSafeInteger(interval) || interval < 0 || interval > 2147483647)
      return {status: 'unknown', value: {...receipt, error: 'Invalid provider task polling interval'}}
    // The Call commits its original task and wait together. Recovery can
    // observe this same task without resubmitting a provider operation.
    try {
      return {continuation: {position: 'mcp.task', state: capture(reply.task, 1048576)},
        wait: {operation: 'timer.delay', ms: Math.max(1, interval)}}
    } catch {
      return {status: 'unknown', value: {...receipt, error: 'Cannot retain the accepted MCP task receipt'}}
    }
  }
}
