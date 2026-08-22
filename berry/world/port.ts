import type { Hash } from "../tape/hash.ts"
import type { Content, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import type { Tape } from "../tape/tape.ts"
import type { Processor } from "../processor/processor.ts"
import type { RefStore } from "../processor/ref.ts"
import type { Registers } from "../processor/registers.ts"
import { commit } from "../processor/registers.ts"
import type { Handlers } from "../processor/tools.ts"
import type { Clock } from "./clock.ts"
import { timestamped } from "./clock.ts"

/**
 * THE PORT — the world's hand on one computation. It holds the
 * computation's register file between runs (the machine's one mutable cell
 * beside the durable root) and is the world's one way of speaking onto the
 * chain. A delivered input is an EVENT: it leads with the head it arrived
 * after and carries the clock's reading as its leading { at } (the port is
 * the hand nearest the local world's event). The write is the activation:
 * an idle port appends and runs; while a run holds the chain the loop is
 * its one writer (W), so the port hands the words to the loop's inbox and
 * the loop appends them before its next step. The register file mirrors
 * every head write of the run as it happens — a calling output stands on
 * the page while its handler runs. The operator's cut aborts the run's
 * signal; the loop records the cut and the port runs on if words wait.
 * Power-on restores the register file from the durable root, or writes
 * genesis.
 */
/** The genesis text a machine is born with when the composition names none. */
export const DEFAULT_SYSTEM = [
  "You are Berry, a machine whose memory is an append-only tape: every message in your window is a record, and each begins with its handle, like [#1a2b3c4d5e6f].",
  "A handle is an address. `load` reads that record in full into your next window; `set_base` makes your window start at it, dropping everything older from view (still reachable by handle).",
  "Your tool calls and their results are records too. Speak plainly to the operator; call a tool only when the answer needs it, and answer in the operator's language.",
].join("\n")

export type PortDeps = Readonly<{
  processor: Processor
  tape: Tape
  ref: RefStore
  handlers: Handlers
  budget: number
  /** the genesis system text — read once, at genesis (a restored machine keeps its own) */
  system?: string
  clock?: Clock
  /** A run that threw past the loop's own handler — a bug, not a step's exception; the composition hears it (the head stands where the ref last saw it). */
  onFault?: (error: unknown) => void
}>

export class Port {
  readonly #deps: PortDeps
  #registers: Registers
  #running: AbortController | undefined
  #inbox: ((head: Hash) => Draft)[] = []
  #idle: (() => void)[] = []

  constructor(deps: PortDeps) {
    this.#deps = deps
    const root = deps.ref.read()
    this.#registers = root === undefined ? deps.processor.genesis(deps.system ?? DEFAULT_SYSTEM) : deps.processor.restore(root)
    if (root === undefined) deps.ref.write(this.#registers.head)
  }

  get registers(): Registers {
    return this.#registers
  }

  /** A run holds the chain. */
  get busy(): boolean {
    return this.#running !== undefined
  }

  /** Settles when no run holds the chain and no words wait. */
  whenIdle(): Promise<void> {
    return this.#running === undefined && this.#inbox.length === 0 ? Promise.resolve() : new Promise((done) => this.#idle.push(done))
  }

  /** Deliver an input — the write is the activation; authorship rides in
   * provenance (the local world, or an external machine's words). */
  deliver(content: Content, author: "world" | "process" = "world"): void {
    const stamped = timestamped(content, this.#deps.clock)
    this.#inbox.push((head) => draftOf({ kind: "input", content: stamped, tag: this.#registers.tag }, author, head))
    if (this.#running === undefined) void this.#drain()
  }

  /** The console interrupt: cut the running turn — the run's signal
   * aborts; the loop records the cut on the head it ended. Nothing runs:
   * nothing to cut. */
  interrupt(): boolean {
    if (this.#running === undefined) return false
    this.#running.abort()
    return true
  }

  async #drain(): Promise<void> {
    while (this.#inbox.length > 0) {
      const controller = new AbortController()
      this.#running = controller
      try {
        for (const compose of this.#inbox.splice(0)) this.#registers = commit(this.#registers, this.#deps.tape.append(compose(this.#registers.head)))
        this.#deps.ref.write(this.#registers.head) // the words stand before the run: a power loss keeps them
        this.#registers = await this.#deps.processor.run(this.#registers, {
          handlers: this.#deps.handlers,
          budget: this.#deps.budget,
          signal: controller.signal,
          inbox: () => this.#inbox.splice(0),
          onCommit: (registers) => void (this.#registers = registers), // the page reads the register file per commit, not per run
        })
      } catch (error) {
        this.#deps.onFault?.(error)
      } finally {
        this.#running = undefined
      }
    }
    for (const done of this.#idle.splice(0)) done()
  }
}
