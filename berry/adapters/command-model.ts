import type { Computer, ComputerEvent, ComputerLaunch, ComputerProcess } from "../world/computer.ts"
import { encodeHex } from "../processor/hex.ts"
import { encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { Context, Generation, Model } from "../processor/model.ts"

export type CommandModelOptions = Readonly<{
  computer: Computer
  timeoutMs: number
  maxOutputBytes: number
}>

const jsonText = (value: Json): string => new TextDecoder().decode(encodeJson(value))

const launch = (argument: Json | undefined): ComputerLaunch => {
  if (!isJsonObject(argument)) throw new Error("command argument is not an object")
  const admitted = new Set(["command", "cwd", "environment"])
  for (const name of Object.keys(argument)) if (!admitted.has(name)) throw new Error(`unknown command argument: ${name}`)
  const command = argument["command"]
  if (typeof command !== "string" || command === "") throw new Error("command argument is not a non-empty string")
  const cwd = argument["cwd"]
  if (cwd !== undefined && typeof cwd !== "string") throw new Error("command cwd is not a string")
  const environment = argument["environment"]
  if (environment !== undefined && (!isJsonObject(environment) || Object.values(environment).some((value) => typeof value !== "string"))) {
    throw new Error("command environment is not a string map")
  }
  return {
    kind: "command",
    command,
    ...(cwd === undefined ? {} : { cwd }),
    ...(environment === undefined ? {} : { environment: environment as Readonly<Record<string, string>> }),
  }
}

const result = (events: readonly ComputerEvent[]): Generation => {
  const value: Json = {
    events: events.map((event): Json => event.kind === "exit"
      ? { exit: { code: event.code, signal: event.signal } }
      : { [event.kind]: encodeHex(event.bytes) }),
  }
  return Object.freeze({ items: Object.freeze([{ kind: "text" as const, text: jsonText(value) }]), finishReason: "stop" as const })
}

/** A closed-call execution unit backed by the external Computer port. */
export class CommandModel implements Model {
  readonly #computer: Computer
  readonly #timeoutMs: number
  readonly #maxOutputBytes: number

  constructor(options: CommandModelOptions) {
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("timeoutMs must be a positive integer")
    if (!Number.isSafeInteger(options.maxOutputBytes) || options.maxOutputBytes <= 0) throw new Error("maxOutputBytes must be a positive integer")
    this.#computer = options.computer
    this.#timeoutMs = options.timeoutMs
    this.#maxOutputBytes = options.maxOutputBytes
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const request = launch(context.argument)
    const local = new AbortController()
    const timer = setTimeout(() => local.abort(new DOMException("command timed out", "TimeoutError")), this.#timeoutMs)
    const lifetime = signal === undefined ? local.signal : AbortSignal.any([signal, local.signal])
    let process: ComputerProcess | undefined
    let exited = false
    try {
      process = await this.#computer.spawn(request, lifetime)
      const events: ComputerEvent[] = []
      let bytes = 0
      let failure: Error | undefined
      for await (const event of process.events()) {
        if (event.kind !== "exit") {
          bytes += event.bytes.length
          if (bytes > this.#maxOutputBytes && failure === undefined) {
            failure = new Error(`command output exceeds ${this.#maxOutputBytes} bytes`)
            local.abort(failure)
          }
          if (failure === undefined) events.push(event)
        } else {
          exited = true
          events.push(event)
        }
      }
      if (failure !== undefined) throw failure
      lifetime.throwIfAborted()
      if (!exited) throw new Error("command ended without an exit event")
      return result(events)
    } finally {
      clearTimeout(timer)
      if (process !== undefined && !exited) {
        local.abort(new DOMException("command generation ended", "AbortError"))
        await process.stop()
      }
    }
  }
}
