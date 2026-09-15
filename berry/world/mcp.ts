import type { ProcessAttachment } from "./process-attachment.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { ComputerTools } from "./computer-tools.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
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

/** Foreign protocols are composed above ComputerTools, never decoded by it. */
export class Mcp implements Tool {
  readonly #processes: Pick<ComputerTools, "withProcess">
  readonly #clock: () => number
  readonly #connections = new WeakMap<ProcessAttachment, McpConnection>()
  readonly #effects = new Map<string, Promise<Address>>()
  readonly definition = {
    name: "mcp",
    description: "Call the installed MCP client on an existing process. Omit tool and describe to list its catalog; cursor continues it. describe returns a foreign tool schema; tool with args invokes it. Request identity, JSON framing and waiting for the matching reply are automatic. ok reports operation success. indeterminate means the action may have happened and the connection was stopped: inspect actual state before repeating a mutation. Complete results and artifacts are saved at the returned paths.",
    parameters: { type: "object", required: ["process"], additionalProperties: false, properties: {
      process: { type: "string" }, tool: { type: "string" }, args: { type: "object" }, describe: { type: "string" }, cursor: { type: "integer", minimum: 0 }, timeoutMs: { type: "integer", minimum: 1, maximum: 300_000 },
    } },
  } as const

  constructor(processes: Pick<ComputerTools, "withProcess">, clock: () => number) {
    this.#processes = processes
    this.#clock = clock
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
    exactArguments(args, ["process"], ["tool", "args", "describe", "cursor", "timeoutMs"], "mcp")
    const { process, timeoutMs = 50_000, ...request } = args
    if (typeof process !== "string" || !process) throw new Error("mcp.process must name an existing process")
    if (!Number.isSafeInteger(timeoutMs) || (timeoutMs as number) < 1 || (timeoutMs as number) > 300_000) throw new Error("mcp.timeoutMs must be in 1..300000")
    for (const key of ["tool", "describe"] as const) if (request[key] !== undefined && (typeof request[key] !== "string" || !request[key])) throw new Error(`mcp.${key} must be a nonempty string`)
    if (request.tool !== undefined && request.describe !== undefined) throw new Error("mcp takes tool or describe, not both")
    if (request.args !== undefined && (!isJsonObject(request.args) || request.tool === undefined)) throw new Error("mcp.args requires tool and must be an object")
    if (request.cursor !== undefined && (!Number.isSafeInteger(request.cursor) || (request.cursor as number) < 0 || request.tool !== undefined || request.describe !== undefined)) throw new Error("mcp.cursor is a nonnegative catalog offset")
    signal?.throwIfAborted()
    const timeout = Math.max(1, Math.floor(Math.min(timeoutMs as number, invocation.remainingMs ?? Infinity)))
    return this.#processes.withProcess(process, async attachment => {
      let connection = this.#connections.get(attachment)
      if (connection === undefined) { connection = new McpConnection(attachment, this.#clock); this.#connections.set(attachment, connection) }
      return appendValue(memory, await connection.request(id, request, timeout, signal))
    })
  }
}
