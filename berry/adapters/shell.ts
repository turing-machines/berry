import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import type { ComputerSessions } from "../world/process.ts"
import type { Tool } from "../world/tool.ts"

export class Shell implements Tool {
  readonly definition: ToolDefinition = {
    name: "shell",
    description: "Run one shell command in the machine workspace.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" }, cwd: { type: "string" }, timeoutMs: { type: "integer", minimum: 1 } },
      required: ["command"],
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions
  readonly #json = new CanonicalCodec()

  constructor(sessions: ComputerSessions) {
    this.#sessions = sessions
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!this.#json.isRecord(args) || typeof args["command"] !== "string") throw new Error("shell.command must be a string")
    if (Object.keys(args).some((key) => !["command", "cwd", "timeoutMs"].includes(key))) throw new Error("shell has an unknown argument")
    const cwd = args["cwd"]
    const timeout = args["timeoutMs"]
    if (cwd !== undefined && typeof cwd !== "string") throw new Error("shell.cwd must be a string")
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || (timeout as number) <= 0)) throw new Error("shell.timeoutMs must be a positive integer")
    const result = await this.#sessions.run({ kind: "command", command: args["command"], ...(cwd === undefined ? {} : { cwd }) }, {
      ...(timeout === undefined ? {} : { timeoutMs: timeout as number }),
      ...(signal === undefined ? {} : { signal }),
    })
    return [
      { kind: "json", value: { ok: result.exitCode === 0, exitCode: result.exitCode } },
      ...(result.stdout.length === 0 ? [] : [{ kind: "text" as const, text: new TextDecoder().decode(result.stdout) }]),
      ...(result.stderr.length === 0 ? [] : [{ kind: "text" as const, text: new TextDecoder().decode(result.stderr) }]),
    ]
  }
}
