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
 * register — the heterogeneous ALU. Each call it reads the register, reads
 * the bound record's text as a catalog name, and routes the completion
 * through that model, configuring a name once and holding it. The machine
 * always runs: an unset register, an unreadable record or an unconfigurable name
 * falls back to the operator's default model, and the log says why.
 * Selection is sampling-side (§2.3): the same tip and registers compile
 * to the same bytes whoever answers.
 */
export const switchboard = (
  board: Readonly<{
    /** the model register — the machine's own, read late */
    register: () => Hash | undefined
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
      const bound = board.register()
      if (bound === undefined) return board.fallback.complete(context, signal)
      const block = board.read(bound)
      const name = block === undefined ? "" : textOfBody(block.body).trim()
      if (name === "") {
        log.warn("backend_unnamed", { register: bound as string, hint: "the model register's record carries no text name; the default model runs" })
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
