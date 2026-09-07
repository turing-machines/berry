import { isObservation, type Context } from "../processor/model.ts"
import { EMPTY_LIMIT_REASON } from "../processor/processor.ts"

/** THE EFFORT GOVERNOR (cpufreq canon: the performance state follows the observed load; the processor stays
 * timeless and economy stays composition policy). Each generation is judged fresh from the compiled window: the
 * number of trailing rejections that were reasoning spirals, generations that reached their output limit
 * carrying nothing. One or more means the next generation runs calm: low reasoning effort and a bounded output,
 * so a spiral costs a fraction of the budget and the model is pushed to act. A generation that produces
 * anything ends the calm. */
export const spiralDepth = (context: Context): number => {
  let depth = 0
  for (let at = context.messages.length - 1; at >= 0; at -= 1) {
    const message = context.messages[at]!
    if (isObservation(message)) continue
    const text = message.role === "user" && !("source" in message) && message.content[0]?.kind === "text" ? message.content[0].text : ""
    if (!text.startsWith(`generation rejected: ${EMPTY_LIMIT_REASON}`)) break
    depth += 1
  }
  return depth
}

/** The output bound of a calm generation. */
export const CALM_OUTPUT = 8_192
