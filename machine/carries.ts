import type { JsonValue } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"

/** The register keeps this many passes' carries — far beyond any window
 * that could still be continuing one of them. */
const CAPACITY = 64

/**
 * The continuation carry register (§10.15): an adapter ends a
 * call-bearing stream by handing back the pass's reasoning as one opaque
 * value in the provider's own structure. Machine keys it to the pass's
 * first minted call ID in runtime memory — never a block — and returns
 * it only while the window still ends with the exchange that minted it.
 * Restart forgets it; absence is lawful and the model re-derives.
 */
export class Carries {
  private readonly held = new Map<string, JsonValue>()

  keep(firstCall: BlockId | undefined, carry: JsonValue | null): void {
    if (firstCall === undefined || carry === null) return
    this.held.delete(firstCall)
    this.held.set(firstCall, carry)
    for (const key of this.held.keys()) {
      if (this.held.size <= CAPACITY) break
      this.held.delete(key)
    }
  }

  take(firstCall: BlockId | undefined): JsonValue | null {
    if (firstCall === undefined) return null
    return this.held.get(firstCall) ?? null
  }
}
