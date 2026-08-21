import type { Hash } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import { textOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("model")

/**
 * The switchboard (§5): the composition's one reader of the `model`
 * register — the heterogeneous ALU. Each call it reads the pin, reads
 * the pinned record's text as a catalog name, and routes the completion
 * through that model, configuring a name once and holding it. The machine
 * always runs: an unset pin, an unreadable record or an unconfigurable name
 * falls back to the operator's default model, and the log says why.
 * Selection is sampling-side (§2.3): the same tip and registers compile
 * to the same bytes whoever answers.
 */
export const switchboard = (
  board: Readonly<{
    /** the current model pin — the machine's own register, read late */
    pin: () => Hash | undefined
    read: BlockReader
    /** the operator's default model */
    fallback: Model
    /** model a catalog name on demand; undefined refuses and falls back */
    backend: (name: string) => Model | undefined
  }>,
): Model => {
  const backends = new Map<string, Model>()
  return {
    complete(context: Context, signal?: AbortSignal): Promise<Completion> {
      const pin = board.pin()
      if (pin === undefined) return board.fallback.complete(context, signal)
      const block = board.read(pin)
      const name = block === undefined ? "" : textOfBody(block.body).trim()
      if (name === "") {
        log.warn("backend_unnamed", { pin: pin as string, hint: "the model pin's record carries no text name; the default model runs" })
        return board.fallback.complete(context, signal)
      }
      let model = backends.get(name)
      if (model === undefined) {
        model = board.backend(name)
        if (model === undefined) {
          log.warn("backend_unknown", { name, hint: "no model answers this name; the default model runs" })
          return board.fallback.complete(context, signal)
        }
        backends.set(name, model)
      }
      return model.complete(context, signal)
    },
  }
}
