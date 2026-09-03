import type { Logger } from "../infra/log.ts"
import type { Context, Generation, Model } from "../processor/model.ts"

export type EffortGovernorOptions = Readonly<{
  calm: Model
  sharp: Model
  log?: Logger
}>

/** Chooses model effort from the immutable compiled context of each step. */
export class EffortGovernor implements Model {
  readonly #calm: Model
  readonly #sharp: Model
  readonly #log: Logger | undefined

  constructor(options: EffortGovernorOptions) {
    this.#calm = options.calm
    this.#sharp = options.sharp
    this.#log = options.log
  }

  generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const opening = !context.messages.some((message) => message.role === "assistant")
    this.#log?.info("effort", { tier: opening ? "sharp" : "calm", reason: opening ? "opening" : "continuation" })
    return (opening ? this.#sharp : this.#calm).generate(context, signal)
  }
}
