import type { Json } from "../memory/codec.ts"
import type { Completion } from "../memory/block.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"

/** Deterministic model implementation for tests and replay fixtures. */
export class ScriptedModel implements Model {
  readonly contexts: Context[] = []
  readonly #reel: Completion[]

  constructor(reel: readonly Completion[]) {
    this.#reel = [...reel]
  }

  complete(context: Context): Promise<Completion> {
    this.contexts.push(context)
    return Promise.resolve(this.#reel.shift() ?? { stop: "halt", content: [] })
  }

  static say(text: string): Completion {
    return { stop: "halt", content: [{ kind: "text", text }] }
  }

  static call(tool: string, args: Json): Completion {
    return { stop: "halt", content: [], call: { tool, args } }
  }

  static bundle(...calls: readonly Readonly<{ tool: string; args: Json }>[]): Completion {
    return { stop: "halt", content: [], calls }
  }
}
