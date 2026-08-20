import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"

/** A scripted compute organ for witnesses: completions come from a fixed
 * reel; every compiled context is kept for assertions. */
export class ScriptedModel implements Model {
  readonly contexts: Context[] = []
  private readonly reel: Completion[]

  constructor(reel: readonly Completion[]) {
    this.reel = [...reel]
  }

  complete(context: Context): Promise<Completion> {
    this.contexts.push(context)
    const next = this.reel.shift() ?? { stop: "halt", content: [] }
    return Promise.resolve(next)
  }
}

export const say = (text: string): Completion => ({ stop: "halt", content: [{ kind: "text", text }] })

export const trap = (tool: string, args: Json): Completion => ({
  stop: "trap",
  content: [],
  call: { tool, args },
})

/** A BUNDLE completion: several requests issued in one turn. */
export const bundle = (...calls: readonly Readonly<{ tool: string; args: Json }>[]): Completion => ({
  stop: "trap",
  content: [],
  calls,
})
