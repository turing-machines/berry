import type { ProcessAttachment } from "./process-attachment.ts"
import type { Observation } from "./receipt.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import type { ToolDefinition } from "../model.ts"
import { toolDefinition } from "../processor/context-descriptor.ts"
import { reference } from "../processor/references.ts"
import { appendValue, argumentObject, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { requestId } from "../processor/record.ts"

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

  async request(id: string, args: Readonly<Record<string, Json>>, timeoutMs: number, signal?: AbortSignal): Promise<Json> {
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
  launch(id: string, command: string, signal?: AbortSignal): Promise<ProcessAttachment>
  end(id: string): Promise<Observation>
}>

type Connection = Readonly<{
  id: string
  name: string
  command: string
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
  readonly #connections = new Map<string, Connection>()
  readonly #effects = new Map<string, Promise<Address>>()
  readonly definition = {
    name: "mcp",
    description: "Connect an MCP server to this machine or disconnect one. connect starts the server from its shell line through the installed MCP client, records its catalog and offers every tool of the server by name, in this frame and every frame that offers mcp, for as long as the connection stands; the receipt names the connection, the catalog Block and the tools bound. disconnect ends the connection and its process; its tools are offered no more. list names the standing connections. A browser opened with the browser tool connects its automation itself.",
    parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
      action: { enum: ["connect", "disconnect", "list"] },
      command: { type: "string", description: "connect: the server's own shell line, as its documentation gives it; the installed client is put in front of it" },
      name: { type: "string", description: "connect: a short name for the connection" },
      connection: { type: "string", description: "disconnect: the connection to end" },
      timeoutMs: { type: "integer", minimum: 1, maximum: 300_000 },
    } },
  } as const

  constructor(processes: ConnectionProcesses, line: (command: string) => string, reserved: () => Iterable<string>, clock: () => number) {
    this.#processes = processes
    this.#line = line
    this.#reserved = reserved
    this.#clock = clock
  }

  /** The tools of the standing connections, as they stand: a connection whose process ended or whose link closed
   * brings none. */
  get tools(): readonly Tool[] {
    return [...this.#connections.values()].filter(connection => !connection.link.closed && !connection.attachment.exited).flatMap(connection => connection.tools)
  }

  list(): Json {
    return [...this.#connections.values()].map(connection => ({
      connection: connection.id, name: connection.name, catalog: reference(connection.catalog),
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
    exactArguments(args, ["action"], ["command", "name", "connection", "timeoutMs"], "mcp")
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
    return appendValue(memory, await this.connect(memory, id, args["command"], name, Math.min((timeout as number | undefined) ?? CONNECT_TIMEOUT_MS, invocation.remainingMs ?? Infinity), signal))
  }

  /** Start the server behind the installed client, read its catalog, record it and bind its tools. The process is the
   * connection's id; a connection that fails to stand leaves no process behind. */
  async connect(memory: Memory, id: string, command: string, name: string, timeoutMs = CONNECT_TIMEOUT_MS, signal?: AbortSignal): Promise<Json> {
    if (this.#connections.has(id)) throw new Error(`connection already stands: ${id}`)
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) throw new Error("mcp connection name is 1 to 32 letters, digits, _ or -")
    const timeout = Math.max(1, Math.floor(Math.min(timeoutMs, 300_000)))
    // The connection's process lives as long as the connection, never as long as the run that made it: the run's
    // cancellation bounds the handshake alone, and a handshake it cuts ends the process (2026-09-16: a prelude's
    // settle run ended right after the browser opened, and the page's automation went down with the run).
    signal?.throwIfAborted()
    const attachment = await this.#processes.launch(id, this.#line(command))
    const link = new McpConnection({ write: (...args) => attachment.write(...args), observe: (...args) => attachment.observe(...args), stop: () => this.#processes.end(id) }, this.#clock)
    let reply: Json
    try { reply = await link.request(`${id}:catalog`, { catalog: true }, timeout, signal) }
    catch (error) { await link.close().catch(() => undefined); throw error }
    if (!isJsonObject(reply) || reply["ok"] !== true || !isJsonObject(reply["result"]) || !Array.isArray(reply["result"]["tools"])) {
      await link.close()
      throw new Error(`MCP server did not stand: ${isJsonObject(reply) && typeof reply["error"] === "string" ? reply["error"] : "no catalog"}`)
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
        reserved.add(definition.name)
        tools.push(this.#tool(id, definition))
      } catch (error) {
        unbound.push({ name: declaredName, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    const catalog = appendValue(memory, { connection: id, name, command, tools: declared })
    const connection: Connection = Object.freeze({ id, name, command, attachment, link, catalog, tools: Object.freeze(tools), unbound: Object.freeze(unbound) })
    this.#connections.set(id, connection)
    return { connection: id, name, process: id, catalog: reference(catalog), tools: tools.map(tool => tool.definition.name), ...(unbound.length === 0 ? {} : { unbound }) }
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
    if (connection === undefined || connection.link.closed || connection.attachment.exited) throw new Error(`${definition.name}: its connection ${id} no longer stands; connect the server again`)
    const args = argumentObject(memory, invocation.argument, definition)
    signal?.throwIfAborted()
    const timeout = Math.max(1, Math.floor(Math.min(CALL_TIMEOUT_MS, invocation.remainingMs ?? Infinity)))
    const reply = await connection.link.request(request, { tool: definition.name, args }, timeout, signal)
    if (isJsonObject(reply) && reply["indeterminate"] === true) this.#connections.delete(id)
    return appendValue(memory, reply)
  }
}
