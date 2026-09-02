import type { Json } from "../memory/codec.ts"
import type { Model, ModelRequest, ModelResponse } from "../model/model.ts"

/** Deterministic model implementation for tests and replay fixtures. */
export class ScriptedModel implements Model {
  readonly contexts: ModelRequest[] = []
  readonly #reel: ModelResponse[]

  constructor(reel: readonly ModelResponse[]) {
    this.#reel = [...reel]
  }

  respond(request: ModelRequest): Promise<ModelResponse> {
    this.contexts.push(request)
    return Promise.resolve(this.#reel.shift() ?? { status: "completed", output: [] })
  }

  static say(text: string): ModelResponse {
    return { status: "completed", output: [{ type: "text", text }] }
  }

  static call(tool: string, args: Json): ModelResponse {
    return { status: "completed", output: [{ type: "tool_call", name: tool, args }] }
  }

  static bundle(...calls: readonly Readonly<{ tool: string; args: Json }>[]): ModelResponse {
    return { status: "completed", output: calls.map((call) => ({ type: "tool_call", name: call.tool, args: call.args })) }
  }
}
