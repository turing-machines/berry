import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { encodeHex } from "../processor/hex.ts"
import { encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { Context, ToolDefinition } from "../processor/model.ts"
import { requestId } from "../processor/record.ts"
import { argumentObject, decodeArgument, encodeArgument, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import type { Computer, ComputerEvent, ComputerLaunch, ComputerProcess } from "./computer.ts"

type Observation = Readonly<{ state: "running" | "exited"; events: readonly ComputerEvent[]; truncated: boolean }>

const eventJson = (event: ComputerEvent): Json => event.kind === "exit"
  ? { exit: { code: event.code, signal: event.signal } }
  : { [event.kind]: encodeHex(event.bytes) }

class Session {
  readonly #process: ComputerProcess
  readonly #limit: number
  readonly #events: ComputerEvent[] = []
  readonly #waiters = new Set<() => void>()
  readonly #driving: Promise<void>
  #bytes = 0
  #done = false
  #truncated = false

  constructor(process: ComputerProcess, limit: number) {
    this.#process = process
    this.#limit = limit
    this.#driving = this.#drive()
  }

  async write(bytes: Uint8Array, end: boolean, signal?: AbortSignal): Promise<number> {
    const written = bytes.length === 0 ? 0 : await this.#process.write(bytes, signal)
    if (end) await this.#process.close()
    return written
  }

  async observe(timeoutMs: number | undefined, signal?: AbortSignal): Promise<Observation> {
    if (this.#events.length === 0 && !this.#done && timeoutMs !== undefined) await this.#wait(timeoutMs, signal)
    const events = this.#events.splice(0)
    return { state: this.#done ? "exited" : "running", events, truncated: this.#truncated }
  }

  async stop(): Promise<Observation> {
    await this.#process.stop()
    await this.#driving
    return this.observe(undefined)
  }

  async #drive(): Promise<void> {
    try {
      for await (const event of this.#process.events()) {
        if (event.kind === "exit") this.#events.push(event)
        else {
          const remaining = this.#limit - this.#bytes
          if (remaining > 0) this.#events.push({ kind: event.kind, bytes: event.bytes.slice(0, remaining) })
          this.#bytes += event.bytes.length
          if (this.#bytes > this.#limit) this.#truncated = true
        }
        if (event.kind === "exit") this.#done = true
        this.#notify()
      }
    } finally {
      this.#done = true
      this.#notify()
    }
  }

  #wait(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) return Promise.reject(new Error("timeoutMs must be a positive integer"))
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        clearTimeout(timer)
        this.#waiters.delete(finish)
        signal?.removeEventListener("abort", abort)
        resolve()
      }
      const abort = (): void => {
        clearTimeout(timer)
        this.#waiters.delete(finish)
        reject(signal?.reason)
      }
      const timer = setTimeout(finish, timeoutMs)
      this.#waiters.add(finish)
      signal?.addEventListener("abort", abort, { once: true })
    })
  }

  #notify(): void {
    for (const waiter of [...this.#waiters]) waiter()
  }
}

const wait = (value: Json | undefined): number | undefined => {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || (value as number) <= 0) throw new Error("waitMs must be a positive integer")
  return value as number
}

const processName = (value: Json | undefined): string => {
  if (typeof value !== "string" || value === "") throw new Error("process must be a non-empty string")
  return value
}

const spawnArguments = (args: Readonly<Record<string, Json>>): Readonly<{
  command: string
  cwd?: string
  environment?: Readonly<Record<string, string>>
  waitMs?: number
}> => {
  exactArguments(args, ["command"], ["cwd", "environment", "waitMs"])
  const command = args["command"]
  if (typeof command !== "string" || command === "") throw new Error("spawn.command must be a non-empty string")
  const cwd = args["cwd"]
  if (cwd !== undefined && typeof cwd !== "string") throw new Error("spawn.cwd must be a string")
  const environment = args["environment"]
  if (environment !== undefined && (!isJsonObject(environment) || Object.values(environment).some((value) => typeof value !== "string"))) throw new Error("spawn.environment must be a string map")
  const waitMs = wait(args["waitMs"])
  return Object.freeze({ command, ...(cwd === undefined ? {} : { cwd }), ...(environment === undefined ? {} : { environment: environment as Readonly<Record<string, string>> }), ...(waitMs === undefined ? {} : { waitMs }) })
}

const stdinArguments = (args: Readonly<Record<string, Json>>): Readonly<{
  process: string
  text?: string
  from?: Address
  end: boolean
  waitMs?: number
}> => {
  exactArguments(args, ["process"], ["text", "from", "end", "waitMs"])
  const process = processName(args["process"])
  const text = args["text"]
  const from = args["from"]
  if (text !== undefined && typeof text !== "string") throw new Error("stdin.text must be a string")
  if (from !== undefined && typeof from !== "string") throw new Error("stdin.from must be an address")
  if (text !== undefined && from !== undefined) throw new Error("stdin takes text or from, not both")
  const end = args["end"] ?? false
  if (typeof end !== "boolean") throw new Error("stdin.end must be boolean")
  const waitMs = wait(args["waitMs"])
  return Object.freeze({ process, ...(text === undefined ? {} : { text }), ...(from === undefined ? {} : { from: Address.parse(from) }), end, ...(waitMs === undefined ? {} : { waitMs }) })
}

const stopArguments = (args: Readonly<Record<string, Json>>): string => {
  exactArguments(args, ["process"])
  return processName(args["process"])
}

const result = (memory: Memory, process: string, observation: Observation, extra: Readonly<Record<string, Json>> = {}): Address => memory.append(encodeJson({
  process,
  state: observation.state,
  events: observation.events.map(eventJson),
  ...(observation.truncated ? { truncated: true } : {}),
  ...extra,
}), [])

export class ComputerTools {
  readonly tools: readonly Tool[]
  readonly #computer: Computer
  readonly #outputBytes: number
  readonly #sessions = new Map<string, Session>()
  readonly #effects = new Map<string, Promise<Address>>()

  constructor(computer: Computer, outputBytes: number) {
    if (!Number.isSafeInteger(outputBytes) || outputBytes <= 0) throw new Error("outputBytes must be a positive integer")
    this.#computer = computer
    this.#outputBytes = outputBytes
    this.tools = Object.freeze([this.#spawn(), this.#stdin(), this.#stop()])
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.#sessions.values()].map((session) => session.stop()))
    this.#sessions.clear()
  }

  #once(invocation: ToolInvocation, effect: () => Promise<Address>): Promise<Address> {
    const id = requestId(invocation.request, invocation.slot)
    const standing = this.#effects.get(id)
    if (standing !== undefined) return standing
    const pending = effect()
    this.#effects.set(id, pending)
    return pending
  }

  #spawn(): Tool {
    const definition: ToolDefinition = {
      name: "spawn",
      description: "Start one persistent Bash process. The returned process identity is used by stdin and stop.",
      parameters: {
        type: "object",
        required: ["command"],
        additionalProperties: false,
        properties: {
          command: { type: "string" },
          cwd: { type: "string" },
          environment: { type: "object", additionalProperties: { type: "string" } },
          waitMs: { type: "integer", minimum: 1 },
        },
      },
    }
    return {
      definition,
      encode: (memory, _context, args) => {
        spawnArguments(args)
        return encodeArgument(memory, args)
      },
      project: (argument) => decodeArgument(argument, "spawn"),
      execute: (memory, invocation, signal) => this.#once(invocation, async () => {
        const args = spawnArguments(argumentObject(memory, invocation.argument, "spawn"))
        const id = requestId(invocation.request, invocation.slot)
        const launch: ComputerLaunch = {
          request: id,
          command: args.command,
          ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
          ...(args.environment === undefined ? {} : { environment: args.environment }),
        }
        const process = await this.#computer.spawn(launch, signal ?? new AbortController().signal)
        const session = new Session(process, this.#outputBytes)
        this.#sessions.set(id, session)
        return result(memory, id, await session.observe(args.waitMs, signal))
      }),
    }
  }

  #stdin(): Tool {
    const definition: ToolDefinition = {
      name: "stdin",
      description: "Write text or one addressed Block's bytes to a process, optionally close stdin, and observe one bounded response.",
      parameters: {
        type: "object",
        required: ["process"],
        additionalProperties: false,
        properties: {
          process: { type: "string" },
          text: { type: "string" },
          from: { type: "string" },
          end: { type: "boolean" },
          waitMs: { type: "integer", minimum: 1 },
        },
      },
    }
    return {
      definition,
      encode: (memory, context: Context, args) => {
        const parsed = stdinArguments(args)
        if (parsed.from === undefined) return encodeArgument(memory, args)
        if (!context.addresses.includes(parsed.from.toString())) throw new Error(`stdin.from is not visible: ${parsed.from}`)
        return encodeArgument(memory, args, [parsed.from])
      },
      project: (argument) => decodeArgument(argument, "stdin"),
      execute: (memory, invocation, signal) => this.#once(invocation, async () => {
        const args = stdinArguments(argumentObject(memory, invocation.argument, "stdin"))
        const session = this.#sessions.get(args.process)
        if (session === undefined) throw new Error(`process does not stand: ${args.process}`)
        let bytes: Uint8Array = new Uint8Array()
        if (args.text !== undefined) bytes = new TextEncoder().encode(args.text)
        if (args.from !== undefined) {
          const argument = memory.get(invocation.argument)
          if (argument === undefined || !argument.edges.some((edge) => edge.equals(args.from as Address))) throw new Error("stdin argument does not hold from")
          const block = memory.get(args.from)
          if (block === undefined) throw new Error(`stdin source does not stand: ${args.from}`)
          bytes = block.data()
        }
        const written = await session.write(bytes, args.end, signal)
        return result(memory, args.process, await session.observe(args.waitMs, signal), { written })
      }),
    }
  }

  #stop(): Tool {
    const definition: ToolDefinition = {
      name: "stop",
      description: "Stop one process and return its remaining ordered output and exit event.",
      parameters: { type: "object", required: ["process"], additionalProperties: false, properties: { process: { type: "string" } } },
    }
    return {
      definition,
      encode: (memory, _context, args) => {
        stopArguments(args)
        return encodeArgument(memory, args)
      },
      project: (argument) => decodeArgument(argument, "stop"),
      execute: (memory, invocation) => this.#once(invocation, async () => {
        const process = stopArguments(argumentObject(memory, invocation.argument, "stop"))
        const session = this.#sessions.get(process)
        if (session === undefined) throw new Error(`process does not stand: ${process}`)
        const observation = await session.stop()
        this.#sessions.delete(process)
        return result(memory, process, observation)
      }),
    }
  }
}
