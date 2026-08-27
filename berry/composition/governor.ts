import type { Completion } from "../memory/block.ts"
import type { Context } from "../processor/compile.ts"
import type { Logger } from "../infra/log.ts"
import type { Model } from "../model/model.ts"

export type EffortGovernorOptions = Readonly<{
  /** The economical wire: the same model at a reduced reasoning effort. */
  calm: Model
  /** The full-effort wire named by the catalog entry. */
  sharp: Model
  log?: Logger
}>

/** The reasoning-effort governor (cpufreq canon: the governor picks the
 * performance state from observed load; the processor stays timeless and
 * economy stays composition policy). Each pass is judged fresh from the
 * compiled record alone:
 *
 * - the opening pass of a task shapes the plan — full effort;
 * - a failed tool answer or a standing fault in the newest results means
 *   the cheap path just failed — full effort;
 * - a routine continuation rides the calm wire.
 */
export class EffortGovernor implements Model {
  readonly #calm: Model
  readonly #sharp: Model
  readonly #log: Logger | undefined

  constructor(options: EffortGovernorOptions) {
    this.#calm = options.calm
    this.#sharp = options.sharp
    this.#log = options.log
  }

  complete(context: Context, signal?: AbortSignal, observe?: boolean): Promise<Completion> {
    const reason = this.#judge(context)
    this.#log?.info("effort", { tier: reason === "routine" ? "calm" : "sharp", reason })
    return (reason === "routine" ? this.#calm : this.#sharp).complete(context, signal, observe)
  }

  #judge(context: Context): "opening" | "trouble" | "routine" {
    const messages = context.messages
    if (!messages.some((message) => message.role === "assistant")) return "opening"
    for (let at = messages.length - 1; at >= 0; at -= 1) {
      const message = messages[at]
      if (message === undefined || message.role === "assistant") break
      if (message.blocks.some((block) => block.type === "tool_result" && block.is_error === true)) return "trouble"
    }
    return "routine"
  }
}
