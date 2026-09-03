import type { Json } from "../processor/json.ts"
import type { Context, Generation, Model } from "../processor/model.ts"

/** Deterministic model implementation for tests and replay fixtures. */
export class ScriptedModel implements Model {
  readonly contexts: Context[] = []
  readonly #reel: Generation[]

  constructor(reel: readonly Generation[]) {
    this.#reel = [...reel]
  }

  generate(context: Context): Promise<Generation> {
    this.contexts.push(context)
    return Promise.resolve(this.#reel.shift() ?? { items: [], finishReason: "stop" })
  }

  static say(text: string): Generation {
    return { items: [{ kind: "text", text }], finishReason: "stop" }
  }

  static call(tool: string, args: Json): Generation {
    return { items: [{ kind: "call", tool, arguments: args }], finishReason: "tool" }
  }

  static bundle(...calls: readonly Readonly<{ tool: string; args: Json }>[]): Generation {
    return { items: calls.map((call) => ({ kind: "call", tool: call.tool, arguments: call.args })), finishReason: "tool" }
  }
}
