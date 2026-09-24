import type { ProcessAttachment } from "./process-attachment.ts"
import type { Observation } from "./receipt.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import { decodeBase64 } from "../utils/base64.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import type { ToolDefinition } from "../model.ts"
import { toolDefinition } from "../processor/context-descriptor.ts"
import { reference } from "../processor/references.ts"
import { appendValue, argumentObject, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { requestId } from "../processor/record.ts"
import type { Secrets } from "./secrets.ts"

/** MCP protocol over an exclusively held ordinary process attachment. Process
 * lifetime, stdio, journal cursors and cancellation remain in the Computer base. */
export class McpConnection {
  readonly #process: Pick<ProcessAttachment, "write" | "observe" | "stop">
  readonly #clock: () => number
  #busy = false
  #closed = false
  #closing: Promise<void> | undefined

  constructor(process: Pick<ProcessAttachment, "write" | "observe" | "stop">, clock: () => number) {
    this.#process = process
    this.#clock = clock
  }

  get closed(): boolean { return this.#closed }

  /** Requests to one connection go one after another: a generation that makes two calls on the same server has the
   * second wait for the first, never refused (WebArena 2026-09-16: two of the model's paired calls answered "already
   * has an outstanding request" and were made again a generation later). */
  #queue: Promise<unknown> = Promise.resolve()
  request(id: string, args: Readonly<Record<string, Json>>, timeoutMs: number, signal?: AbortSignal): Promise<Json> {
    const turn = this.#queue.then(() => this.#request(id, args, timeoutMs, signal))
    this.#queue = turn.catch(() => undefined)
    return turn
  }

  async #request(id: string, args: Readonly<Record<string, Json>>, timeoutMs: number, signal?: AbortSignal): Promise<Json> {
    if (this.#closed) throw new Error("MCP connection is closed")
    if (this.#busy) throw new Error("MCP connection already has an outstanding request")
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw new Error("MCP timeout must be in 1..300000")
    if (Object.hasOwn(args, "id")) throw new Error("MCP request id is assigned by the connection")
    if (id.length < 1 || id.length > 128) throw new Error("MCP request identity must have 1..128 characters")
    signal?.throwIfAborted()
    const bytes = new TextEncoder().encode(`${JSON.stringify({ ...args, id, timeoutMs })}\n`)
    if (bytes.length > 1024 * 1024) throw new Error("MCP request exceeds 1 MiB")
    this.#busy = true
    const deadline = this.#clock() + timeoutMs
    const cancellation = signal === undefined ? AbortSignal.timeout(timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    let buffer = ""
    const decoder = new TextDecoder()
    try {
      const written = await this.#process.write(bytes, false, cancellation)
      if (written !== bytes.length) throw new Error("MCP request was not fully written")
      for (;;) {
        const remaining = deadline - this.#clock()
        if (remaining <= 0) throw new Error("MCP response deadline exceeded")
        const observation = await this.#process.observe(remaining, cancellation)
        if (observation.truncated) throw new Error("MCP process output exceeded its bound")
        for (const event of observation.events) {
          if (event.kind !== "stdout") continue
          buffer += decoder.decode(event.bytes, { stream: true })
          if (Buffer.byteLength(buffer) > 16 * 1024 * 1024) throw new Error("MCP response exceeds 16 MiB")
          let end: number
          while ((end = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, end)
            buffer = buffer.slice(end + 1)
            if (!line.trim()) continue
            const reply = parseJson(line, { repair: false })
            if (!isJsonObject(reply)) throw new Error("Invalid MCP client response")
            if (reply.id !== id) continue
            if (typeof reply.ok !== "boolean") throw new Error("MCP client response requires ok")
            if (reply.indeterminate === true) await this.close()
            return reply
          }
        }
        if (observation.state === "exited") throw new Error("MCP process ended before its response")
      }
    } catch (error) {
      let cleanup: string | undefined
      try { await this.close() } catch (error) { cleanup = error instanceof Error ? error.message : String(error) }
      return { ok: false, indeterminate: true, error: error instanceof Error ? error.message : String(error), ...(cleanup === undefined ? {} : { cleanupError: cleanup }) }
    } finally { this.#busy = false }
  }

  close(): Promise<void> {
    this.#closed = true
    return this.#closing ??= this.#process.stop().then(() => {})
  }
}

/** What the connection manager needs of the Computer base: a process it starts for itself, held in the ledger under its
 * id, and the ordinary end of one. No second process table. */
export type ConnectionProcesses = Readonly<{
  launch(id: string, command: string, signal?: AbortSignal, environment?: Readonly<Record<string, string>>): Promise<ProcessAttachment>
  end(id: string): Promise<Observation>
}>

/** What a connection may name of the composition: the machine's secrets, each put in for this connection's use
 * (`mcp:<name>`) alone, and the shell's own spelling of a variable, so the server's line carries the name and the
 * process's environment the value. */
export type ConnectionSecrets = Readonly<{
  secrets?: Pick<Secrets, "resolve" | "substitute">
  variable?: (name: string) => string
}>

/** The pictures a reply carried beside it stand as Blocks the reply names, so its receipt shows each picture instead of
 * a path to read; the bytes never ride the reply's words. */
const pictured = (memory: Memory, reply: Json): Json => {
  if (!isJsonObject(reply) || !Array.isArray(reply["media"])) return reply
  const media = reply["media"].flatMap(item => {
    if (!isJsonObject(item) || typeof item["data"] !== "string") return []
    const { data, ...named } = item
    try { return [{ ...named, image: reference(memory.append(decodeBase64(data), [])) }] } catch { return [] }
  })
  return { ...reply, media }
}

/** The handle a server's line or environment names a secret by, never the value: the one spelling every tool reads. */
const HANDLE = /\{secret:([A-Za-z0-9_]+)\}/g
/** The spelling that stood before the vault: refused with the road to the one spelling, never read. */
const RETIRED = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/

export type ConnectOptions = Readonly<{
  /** Values for the server's process by name; a value may be a placeholder. */
  environment?: Readonly<Record<string, string>>
  /** Only the tools the server declares read-only (annotations.readOnlyHint) are bound; the rest stay unbound. */
  readOnly?: boolean
  /** A call the machine makes on the server before its tools stand, never the model's and never recorded: a server
   * that attaches to what it drives on some first call attaches here, and a call that fails is a connection that did
   * not stand. */
  first?: Readonly<{ tool: string; args: Readonly<Record<string, Json>> }>
}>

type Connection = Readonly<{
  id: string
  name: string
  command: string
  readOnly: boolean
  attachment: ProcessAttachment
  link: McpConnection
  catalog: Address
  tools: readonly Tool[]
  unbound: readonly Readonly<{ name: string; reason: string }>[]
}>

const CONNECT_TIMEOUT_MS = 60_000
const CALL_TIMEOUT_MS = 50_000
const MAX_TOOLS = 256

/** An MCP connection is an object of the machine: one process the machine starts for it, one catalog Block recording
 * the server's tools as declared, and one binding per tool for as long as the connection stands. The tools are called
 * by their own names like any tool of the machine; the record names each by its definition's address and the catalog
 * by its own, so an inspector reads the call without the process. A connection ends with disconnect or with its
 * process, and its bindings end with it: nothing of a closed connection is offered. Foreign protocols are composed
 * above ComputerTools, never decoded by it. */
export class Mcp implements Tool {
  readonly connects = true as const
  readonly #processes: ConnectionProcesses
  readonly #line: (command: string) => string
  readonly #reserved: () => Iterable<string>
  readonly #clock: () => number
  readonly #secrets: ConnectionSecrets
  readonly #connections = new Map<string, Connection>()
  readonly #effects = new Map<string, Promise<Address>>()
  readonly definition = {
    name: "mcp",
    description: "Connect an MCP server to this machine or disconnect one. connect starts the server from its shell line through the installed MCP client, records its catalog and offers every tool of the server by name, in this frame and every frame that offers mcp, for as long as the connection stands; the receipt names the connection, the catalog Block and the tools bound. A secret the server needs (a token, a key) is never written in the line, the record or a message: it is named by its handle {secret:NAME} in command or in environment, and the machine puts the value into the server's process from its keys, for a key the person allowed for this connection (mcp:<name>). A missing key or one not allowed here is refused by name: the person adds it or allows it in Settings → Keys; never ask them to paste it. disconnect ends the connection and its process; its tools are offered no more. list names the standing connections. A browser opened with the browser tool connects its automation itself.",
    parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
      action: { enum: ["connect", "disconnect", "list"] },
      command: { type: "string", description: "connect: the server's own shell line, as its documentation gives it; the installed client is put in front of it. A secret is named {secret:NAME}, never written" },
      name: { type: "string", description: "connect: a short name for the connection" },
      environment: { type: "object", additionalProperties: { type: "string" }, description: "connect: variables for the server's process; a value names a secret by {secret:NAME}, alone or inside it (\"Bearer {secret:NAME}\")" },
      readOnly: { type: "boolean", description: "connect: bind only the tools the server declares read-only; a server that can change things outside this machine is connected read-only unless the person asked for its changes" },
      connection: { type: "string", description: "disconnect: the connection to end" },
      timeoutMs: { type: "integer", minimum: 1, maximum: 300_000 },
    } },
  } as const

  constructor(processes: ConnectionProcesses, line: (command: string) => string, reserved: () => Iterable<string>, clock: () => number, secrets: ConnectionSecrets = {}) {
    this.#processes = processes
    this.#line = line
    this.#reserved = reserved
    this.#clock = clock
    this.#secrets = secrets
  }

  /** The tools of the standing connections, as they stand: a connection whose process ended or whose link closed
   * brings none. */
  get tools(): readonly Tool[] {
    return [...this.#connections.values()].filter(connection => !connection.link.closed && !connection.attachment.exited).flatMap(connection => connection.tools)
  }

  list(): Json {
    return [...this.#connections.values()].map(connection => ({
      connection: connection.id, name: connection.name, catalog: reference(connection.catalog), ...(connection.readOnly ? { readOnly: true } : {}),
      standing: !connection.link.closed && !connection.attachment.exited, tools: connection.tools.map(tool => tool.definition.name),
    }))
  }

  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const id = requestId(invocation.request, invocation.slot)
    const prior = this.#effects.get(id)
    if (prior !== undefined) return prior
    const pending = this.#execute(memory, invocation, id, signal)
    this.#effects.set(id, pending)
    return pending
  }

  async #execute(memory: Memory, invocation: ToolInvocation, id: string, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["action"], ["command", "name", "connection", "timeoutMs", "environment", "readOnly"], "mcp")
    const timeout = args["timeoutMs"]
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || (timeout as number) < 1 || (timeout as number) > 300_000)) throw new Error("mcp.timeoutMs must be in 1..300000")
    if (args["action"] === "list") return appendValue(memory, this.list())
    if (args["action"] === "disconnect") {
      if (typeof args["connection"] !== "string") throw new Error("mcp.disconnect names the connection to end")
      return appendValue(memory, await this.disconnect(args["connection"]))
    }
    if (args["action"] !== "connect") throw new Error("mcp.action is connect, disconnect or list")
    if (typeof args["command"] !== "string" || args["command"].trim() === "") throw new Error("mcp.connect takes the server's shell line as command")
    const name = typeof args["name"] === "string" && args["name"].trim() !== "" ? args["name"] : "mcp"
    const environment = args["environment"]
    if (environment !== undefined && (!isJsonObject(environment) || Object.values(environment).some(value => typeof value !== "string"))) throw new Error("mcp.environment must be a string map")
    if (args["readOnly"] !== undefined && typeof args["readOnly"] !== "boolean") throw new Error("mcp.readOnly is a boolean")
    const options: ConnectOptions = { ...(environment === undefined ? {} : { environment: environment as Readonly<Record<string, string>> }), ...(args["readOnly"] === undefined ? {} : { readOnly: args["readOnly"] as boolean }) }
    return appendValue(memory, await this.connect(memory, id, args["command"], name, Math.min((timeout as number | undefined) ?? CONNECT_TIMEOUT_MS, invocation.remainingMs ?? Infinity), signal, options))
  }

  /** The handles of a line and its environment resolved for this connection's use: each {secret:NAME} in the line
   * becomes the shell's own reference to NAME, and NAME rides the process's environment with the value; a variable's
   * value has its handles put in. The record keeps the handles; the values reach only the server's process, after the
   * call's words were recorded. A key missing or not allowed here is refused by name and use (Stan staging trace
   * 2026-09-23: with no road for a key, the chat told the person to paste it into the chat or `store` it). */
  async #resolve(command: string, environment: Readonly<Record<string, string>>, name: string): Promise<Readonly<{ line: string; environment: Readonly<Record<string, string>> }>> {
    const retired = [command, ...Object.values(environment)].map(text => RETIRED.exec(text)).find(match => match !== null)
    if (retired) throw new Error(`mcp.connect: {env:${retired[1]}} is not a handle; a secret is named {secret:${retired[1]}}`)
    const use = `mcp:${name}`
    const secrets = this.#secrets.secrets
    const absent = (): Error => new Error(`mcp.connect: this machine holds no keys, so {secret:…} names nothing here; the person adds keys in Settings → Keys`)
    const resolved: Record<string, string> = {}
    const names = [...new Set([...command.matchAll(HANDLE)].map(match => match[1]!))]
    if (names.length > 0 && secrets === undefined) throw absent()
    for (const held of names) resolved[held] = await secrets!.resolve(held, use)
    const line = command.replace(HANDLE, (_, held: string) => (this.#secrets.variable ?? (variable => `"$${variable}"`))(held))
    for (const [variable, value] of Object.entries(environment)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) throw new Error(`mcp.environment names a variable as a shell does: ${variable} is not one`)
      HANDLE.lastIndex = 0
      if (!HANDLE.test(value)) { resolved[variable] = value; continue }
      HANDLE.lastIndex = 0
      if (secrets === undefined) throw absent()
      resolved[variable] = await secrets.substitute(value, use)
    }
    return { line, environment: resolved }
  }

  /** Start the server behind the installed client, read its catalog, record it and bind its tools. The process is the
   * connection's id; a connection that fails to stand leaves no process behind. */
  async connect(memory: Memory, id: string, command: string, name: string, timeoutMs = CONNECT_TIMEOUT_MS, signal?: AbortSignal, options: ConnectOptions = {}): Promise<Json> {
    if (this.#connections.has(id)) throw new Error(`connection already stands: ${id}`)
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) throw new Error("mcp connection name is 1 to 32 letters, digits, _ or -")
    const timeout = Math.max(1, Math.floor(Math.min(timeoutMs, 300_000)))
    const readOnly = options.readOnly === true
    const resolved = await this.#resolve(command, options.environment ?? {}, name)
    // The connection's process lives as long as the connection, never as long as the run that made it: the run's
    // cancellation bounds the handshake alone, and a handshake it cuts ends the process (2026-09-16: a prelude's
    // settle run ended right after the browser opened, and the page's automation went down with the run).
    signal?.throwIfAborted()
    const attachment = await this.#processes.launch(id, this.#line(resolved.line), undefined, Object.keys(resolved.environment).length === 0 ? undefined : resolved.environment)
    const link = new McpConnection({ write: (...args) => attachment.write(...args), observe: (...args) => attachment.observe(...args), stop: () => this.#processes.end(id) }, this.#clock)
    let reply: Json
    try { reply = await link.request(`${id}:catalog`, { catalog: true }, timeout, signal) }
    catch (error) { await link.close().catch(() => undefined); throw error }
    if (!isJsonObject(reply) || reply["ok"] !== true || !isJsonObject(reply["result"]) || !Array.isArray(reply["result"]["tools"])) {
      await link.close()
      throw new Error(`MCP server did not stand: ${isJsonObject(reply) && typeof reply["error"] === "string" ? reply["error"] : "no catalog"}`)
    }
    if (options.first !== undefined) {
      let first: Json
      try { first = await link.request(`${id}:first`, { tool: options.first.tool, args: options.first.args }, timeout, signal) }
      catch (error) { await link.close().catch(() => undefined); throw error }
      if (!isJsonObject(first) || first["ok"] !== true) {
        await link.close()
        throw new Error(`MCP server did not stand: ${options.first.tool} answered ${isJsonObject(first) && typeof first["error"] === "string" ? first["error"] : JSON.stringify(isJsonObject(first) ? first["result"] ?? null : null).slice(0, 300)}`)
      }
    }
    const declared = reply["result"]["tools"].slice(0, MAX_TOOLS)
    const reserved = new Set(this.#reserved())
    for (const connection of this.#connections.values()) if (!connection.link.closed && !connection.attachment.exited) for (const tool of connection.tools) reserved.add(tool.definition.name)
    const tools: Tool[] = []
    const unbound: Readonly<{ name: string; reason: string }>[] = []
    for (const entry of declared) {
      const declaredName = isJsonObject(entry) && typeof entry["name"] === "string" ? entry["name"] : "?"
      try {
        if (!isJsonObject(entry)) throw new Error("not an object")
        const definition = toolDefinition({
          name: entry["name"],
          description: typeof entry["description"] === "string" && entry["description"].trim() !== "" ? entry["description"] : declaredName,
          parameters: isJsonObject(entry["inputSchema"]) ? entry["inputSchema"] : { type: "object" },
        }, `${name} tool ${declaredName}`)
        if (reserved.has(definition.name)) throw new Error("the name is taken by a tool of this machine or of a standing connection")
        if (readOnly && !(isJsonObject(entry["annotations"]) && entry["annotations"]["readOnlyHint"] === true)) throw new Error("the connection is read-only and the server does not declare this tool read-only (annotations.readOnlyHint)")
        reserved.add(definition.name)
        tools.push(this.#tool(id, definition))
      } catch (error) {
        unbound.push({ name: declaredName, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    // The record keeps the line and the environment as the model wrote them: placeholders, never values.
    const catalog = appendValue(memory, { connection: id, name, command, ...(options.environment === undefined ? {} : { environment: options.environment }), ...(readOnly ? { readOnly: true } : {}), tools: declared })
    const connection: Connection = Object.freeze({ id, name, command, readOnly, attachment, link, catalog, tools: Object.freeze(tools), unbound: Object.freeze(unbound) })
    this.#connections.set(id, connection)
    return { connection: id, name, process: id, catalog: reference(catalog), ...(readOnly ? { readOnly: true } : {}), tools: tools.map(tool => tool.definition.name), ...(unbound.length === 0 ? {} : { unbound }) }
  }

  async disconnect(id: string): Promise<Json> {
    const connection = this.#connections.get(id) ?? [...this.#connections.values()].find(held => held.id.startsWith(id))
    if (connection === undefined) throw new Error(`connection does not stand: ${id}${this.#connections.size === 0 ? "; no connection stands" : `; standing: ${[...this.#connections.keys()].join(", ")}`}`)
    this.#connections.delete(connection.id)
    if (!connection.link.closed) await connection.link.close()
    return { disconnected: connection.id, name: connection.name, tools: connection.tools.map(tool => tool.definition.name) }
  }

  /** Every connection ends with the machine's shutdown; the processes end through the Computer base. */
  async shutdown(): Promise<void> {
    for (const connection of [...this.#connections.values()]) {
      this.#connections.delete(connection.id)
      if (!connection.link.closed && !connection.attachment.exited) await connection.link.close().catch(() => undefined)
    }
  }

  #tool(connection: string, definition: ToolDefinition): Tool {
    return {
      definition,
      connection,
      execute: (memory, invocation, signal) => {
        const id = requestId(invocation.request, invocation.slot)
        const prior = this.#effects.get(id)
        if (prior !== undefined) return prior
        const pending = this.#call(connection, definition, memory, invocation, id, signal)
        this.#effects.set(id, pending)
        return pending
      },
    }
  }

  async #call(id: string, definition: ToolDefinition, memory: Memory, invocation: ToolInvocation, request: string, signal?: AbortSignal): Promise<Address> {
    const connection = this.#connections.get(id)
    // The road names how this connection is made again: a browser's automation by opening the page (after a restart
    // the model tried the internal relay URL by hand, 2026-09-21), any other server by connecting it.
    if (connection === undefined || connection.link.closed || connection.attachment.exited) throw new Error(`${definition.name}: its connection ${id} no longer stands; ${connection?.name === "browser" || definition.name.startsWith("browser_") ? "open the page again with browser {action:\"open\", url}, which connects its automation" : "connect the server again with mcp"}`)
    const args = argumentObject(memory, invocation.argument, definition)
    signal?.throwIfAborted()
    const timeout = Math.max(1, Math.floor(Math.min(CALL_TIMEOUT_MS, invocation.remainingMs ?? Infinity)))
    const reply = await connection.link.request(request, { tool: definition.name, args }, timeout, signal)
    if (isJsonObject(reply) && reply["indeterminate"] === true) this.#connections.delete(id)
    return appendValue(memory, pictured(memory, reply))
  }
}
