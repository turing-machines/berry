import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import type { Tool } from "./tool.ts"

export type ComputerRequest = Readonly<{
  command: string
  cwd?: string
  timeoutMs?: number
}>

export type ComputerResult = Readonly<{
  exitCode: number | null
  stdout: string
  stderr: string
}>

export interface Computer {
  run(request: ComputerRequest, signal?: AbortSignal): Promise<ComputerResult>
}

/** The host computer exposed as one language-machine tool. */
export class ComputerTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "computer",
    description: "Run a command on the attached host computer.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
        timeoutMs: { type: "integer", minimum: 1 },
      },
      required: ["command"],
      additionalProperties: false,
    },
  }
  readonly #computer: Computer
  readonly #json = new CanonicalCodec()

  constructor(computer: Computer) {
    this.#computer = computer
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!this.#json.isRecord(args) || typeof args["command"] !== "string") throw new Error("computer.command must be a string")
    if (Object.keys(args).some((key) => !["command", "cwd", "timeoutMs"].includes(key))) throw new Error("computer has an unknown argument")
    const cwd = args["cwd"]
    const timeout = args["timeoutMs"]
    if (cwd !== undefined && typeof cwd !== "string") throw new Error("computer.cwd must be a string")
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || (timeout as number) <= 0)) throw new Error("computer.timeoutMs must be a positive integer")
    const result = await this.#computer.run({
      command: args["command"],
      ...(cwd === undefined ? {} : { cwd }),
      ...(timeout === undefined ? {} : { timeoutMs: timeout as number }),
    }, signal)
    return [
      { kind: "json", value: { ok: result.exitCode === 0, exitCode: result.exitCode } },
      ...(result.stdout === "" ? [] : [{ kind: "text" as const, text: result.stdout }]),
      ...(result.stderr === "" ? [] : [{ kind: "text" as const, text: result.stderr }]),
    ]
  }
}
