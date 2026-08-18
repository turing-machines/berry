import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../machine/compile.ts"

/**
 * The compute organ (§1): context → completion. The shared finite control of
 * every head. Designed stochasticity lives in the sampler; the machine's
 * determinism laws are about compilation, never about sampling (§2.3).
 */

export type Sampling = Readonly<{ temperature?: number; seed?: number }>

export interface Model {
  complete(context: Context, sampling: Sampling): Promise<Completion>
}

/** A scripted model for witnesses: completions come from a fixed reel. */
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
