import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { reference } from "../processor/references.ts"
import type { Logger } from "../utils/log.ts"
import type { Timers } from "../world/timers.ts"

/** What a media session asks for when it ends: its kind's summary routine on one fixed source. */
export type SummaryRequest = (source: Address, named?: Readonly<Record<string, string>>) => Promise<void>

/** The host asks for a summary the way the seed says to: an obligation set for now that invokes the kind's
 * routine on the fixed source once the machine is idle, durable across a restart and retried while the root is
 * busy, by the timer law. The parent never reads the transcript: the routine reads it in its own frame, and only
 * its result comes back to the parent as the invocation's. The routines are the seed's, found by name where the
 * root stands now; the host holds no word of what they say. */
export class Summaries {
  readonly #memory: Memory
  readonly #timers: Timers
  readonly #root: () => Address | undefined
  readonly #utcNow: () => string
  readonly #logger: Logger | undefined

  constructor(memory: Memory, timers: Timers, root: () => Address | undefined, utcNow: () => string, logger?: Logger) {
    this.#memory = memory
    this.#timers = timers
    this.#root = root
    this.#utcNow = utcNow
    this.#logger = logger
  }

  /** The request a kind of media session makes at its end. */
  of(routine: "recording-summary" | "call-summary"): SummaryRequest {
    return async (source, named = {}) => {
      const target = this.routine(routine)
      if (target === undefined) { this.#logger?.warn("summary.unavailable", { routine, source: source.toString() }); return }
      await this.#timers.set(this.#utcNow(), { kind: "invoke", tool: reference(target), args: { ...named, source: reference(source) } })
    }
  }

  /** A routine by its name among the root's descriptors: its tools, the skills its text names, and theirs. */
  routine(name: string): Address | undefined {
    const root = this.#root()
    if (root === undefined) return undefined
    const seen = new Set<string>()
    const pending = [root]
    while (pending.length) {
      const address = pending.shift()!
      if (seen.has(address.toString())) continue
      seen.add(address.toString())
      const descriptor = contextDescriptorAt(this.#memory, address)
      if (descriptor === undefined) continue
      if (descriptor.name === name && !address.equals(root)) return address
      pending.push(...descriptor.tools, ...(this.#memory.get(descriptor.system)?.edges ?? []))
    }
    return undefined
  }
}
