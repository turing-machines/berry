import type { JsonValue } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import type { LlmContext } from "../ports/llm.ts"

/**
 * THE CONTINUATION CARRY between the passes of one turn (§7). A pass that
 * emits calls is continued after they settle, and the provider's contract
 * for interleaved models is that the continuation hands back what the
 * model reasoned with the batch it reasoned it for — or the next pass
 * starts from the model's visible words alone. A live tape paid for the
 * omission with 26k re-derived reasoning tokens and a turn that
 * contradicted its own announced ask.
 *
 * The store is RUNTIME MEMORY and nothing else: the tape never carries a
 * reasoning byte (the pinned law stands), so the carry is keyed to the
 * minted tool_call block ids — the machine's own identity, the same ids
 * the wire uses for correlation — and attached to the recomposed window
 * just before the pass. A restart forgets everything here, and absence is
 * lawful: the model re-derives, which is exactly the pre-carry world.
 * Bounded because a window is: an entry older than the horizon can no
 * longer appear in any continuing window.
 */
const HORIZON = 256

export class CarryStore {
  private readonly entries = new Map<BlockId, JsonValue>()

  /** The pass's carry, remembered under every call it emitted: the wire
   * rebuilds the batch from whichever of them the window still shows. */
  remember(calls: readonly BlockId[], value: JsonValue): void {
    for (const call of calls) {
      this.entries.set(call, value)
      const oldest = this.entries.keys().next()
      if (this.entries.size > HORIZON && !oldest.done) this.entries.delete(oldest.value)
    }
  }

  /** The window with each known call's carry riding its tool_call message.
   * An empty store returns the context untouched. */
  attach(context: LlmContext): LlmContext {
    if (this.entries.size === 0) return context
    let touched = false
    const messages = context.messages.map((message) => {
      if (message.role !== "tool_call") return message
      const value = this.entries.get(message.call)
      if (value === undefined) return message
      touched = true
      return { ...message, carry: value }
    })
    return touched ? { ...context, messages } : context
  }
}
