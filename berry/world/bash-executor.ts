import type { Executor } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, Generation, GenerationItem } from "../processor/model.ts"
import type { Registers } from "../processor/registers.ts"
import type { Computer, ComputerEvent } from "./computer.ts"

const decoder = new TextDecoder()
const strictDecoder = new TextDecoder("utf-8", { fatal: true })

const joined = (parts: readonly Uint8Array[]): Uint8Array => {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

/** Executes one textual entry as Bash inside its existing computation frame. */
export class BashExecutor implements Executor {
  readonly name = "bash"
  readonly #memory: Memory
  readonly #computer: Computer
  readonly #timeoutMs: number
  readonly #outputBytes: number

  constructor(memory: Memory, computer: Computer, timeoutMs: number, outputBytes: number) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("Bash executor timeoutMs must be a positive integer")
    if (!Number.isSafeInteger(outputBytes) || outputBytes <= 0) throw new Error("Bash executor outputBytes must be a positive integer")
    this.#memory = memory
    this.#computer = computer
    this.#timeoutMs = timeoutMs
    this.#outputBytes = outputBytes
  }

  async execute(context: Context, _target: Address, _registers: Registers, signal?: AbortSignal): Promise<Generation> {
    const argumentAddress = Address.parse(context.argument.address)
    const argument = this.#memory.get(argumentAddress)
    if (argument === undefined) throw new Error(`Bash executor argument does not stand: ${argumentAddress}`)
    const argumentData = argument.data()
    const bounded = new AbortController()
    const timeout = AbortSignal.timeout(this.#timeoutMs)
    const lifetime = AbortSignal.any(signal === undefined ? [timeout, bounded.signal] : [signal, timeout, bounded.signal])
    const process = await this.#computer.spawn({
      request: context.request,
      command: context.entry,
      environment: { BERRY_ARGUMENT: argumentAddress.toString() },
    }, lifetime)
    const stdout: Uint8Array[] = []
    const stderr: Uint8Array[] = []
    let size = 0
    let exit: Extract<ComputerEvent, { kind: "exit" }> | undefined
    const collect = (async (): Promise<void> => {
      for await (const event of process.events()) {
        if (event.kind === "exit") {
          exit = event
          continue
        }
        size += event.bytes.length
        if (size > this.#outputBytes) {
          bounded.abort(new Error(`Bash executor output exceeds ${this.#outputBytes} bytes`))
          continue
        }
        if (event.kind === "stdout") stdout.push(event.bytes)
        else stderr.push(event.bytes)
      }
    })()
    try {
      if (argumentData.length > 0) await process.write(argumentData, lifetime)
      await process.close()
      await collect
    } catch (error) {
      await process.stop().catch(() => undefined)
      await collect.catch(() => undefined)
      throw error
    }
    if (size > this.#outputBytes) throw new Error(`Bash executor output exceeds ${this.#outputBytes} bytes`)
    if (exit === undefined) throw new Error("Bash executor ended without an exit event")
    if (exit.code !== 0 || exit.signal !== null) {
      const diagnostic = decoder.decode(joined(stderr)).trim()
      throw new Error(`Bash executor exited with code ${String(exit.code)} signal ${String(exit.signal)}${diagnostic === "" ? "" : `: ${diagnostic}`}`)
    }
    const data = joined(stdout)
    if (data.length === 0) return Object.freeze({ items: Object.freeze([]), finishReason: "stop" })
    let item: GenerationItem
    try { item = { kind: "text", text: strictDecoder.decode(data) } } catch {
      item = { kind: "data", data, mediaType: "application/octet-stream" }
    }
    return Object.freeze({ items: Object.freeze([item]), finishReason: "stop" })
  }
}
