import type { Hash } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import { textOfBody } from "../tape/block.ts"
import type { BlockReader } from "../processor/fold.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("seat")

/**
 * The switchboard (§5): the composition's one reader of the `model`
 * register — the heterogeneous ALU. Each call it reads the pin, reads
 * the pinned record's text as a catalog name, and routes the completion
 * through that seat, seating a name once and holding it. The machine
 * always runs: an unset pin, an unreadable record or an unseatable name
 * falls back to the operator's default seat, and the diary says why.
 * Selection is sampling-side (§2.3): the same tip and registers compile
 * to the same bytes whoever answers.
 */
export const switchboard = (
  board: Readonly<{
    /** the current model pin — the machine's own register, read late */
    pin: () => Hash | undefined
    read: BlockReader
    /** the operator's default seat */
    fallback: Model
    /** seat a catalog name on demand; undefined refuses and falls back */
    seat: (name: string) => Model | undefined
  }>,
): Model => {
  const seated = new Map<string, Model>()
  return {
    complete(context: Context, signal?: AbortSignal): Promise<Completion> {
      const pin = board.pin()
      if (pin === undefined) return board.fallback.complete(context, signal)
      const block = board.read(pin)
      const name = block === undefined ? "" : textOfBody(block.body).trim()
      if (name === "") {
        log.warn("seat_unnamed", { pin: pin as string, hint: "the model pin's record carries no text name; the default seat runs" })
        return board.fallback.complete(context, signal)
      }
      let model = seated.get(name)
      if (model === undefined) {
        model = board.seat(name)
        if (model === undefined) {
          log.warn("seat_unknown", { name, hint: "no seat answers this name; the default seat runs" })
          return board.fallback.complete(context, signal)
        }
        seated.set(name, model)
      }
      return model.complete(context, signal)
    },
  }
}
