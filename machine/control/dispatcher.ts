import type { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import type { CallId } from "./call-id.ts"
import type { CallEntry } from "./events.ts"
import type { Executor, Performed } from "./ports.ts"

export type Landed = Performed | Readonly<{ thrown: unknown }>

type Flight = Readonly<{ controller: AbortController; executor: Executor }>

/** Acts on admitted calls after they are committed: one performance per call in flight, keyed by the call's
 * identity, cut by abort. A performance that lands after its call was cut still lands, and is recorded late. */
export class Dispatcher {
  readonly #flights = new Map<string, Flight>()
  readonly #read: (address: Address) => Block | undefined
  readonly #land: (call: CallId, session: Address, executor: Executor, landed: Landed) => void

  constructor(read: (address: Address) => Block | undefined, land: (call: CallId, session: Address, executor: Executor, landed: Landed) => void) {
    this.#read = read
    this.#land = land
  }

  get busy(): boolean {
    return this.#flights.size > 0
  }

  /** The executor performing a call now. */
  flying(call: CallId): Executor | undefined {
    return this.#flights.get(call.toString())?.executor
  }

  dispatch(session: Address, call: CallId, entry: CallEntry, executor: Executor): void {
    const key = call.toString()
    if (this.#flights.has(key)) return
    const flight = { controller: new AbortController(), executor }
    this.#flights.set(key, flight)
    const land = (landed: Landed): void => {
      if (this.#flights.get(key) === flight) this.#flights.delete(key)
      this.#land(call, session, executor, landed)
    }
    let performing: Promise<Performed>
    try {
      performing = executor.perform({ call, target: entry.call, argument: entry.argument, deadline: entry.deadline, signal: flight.controller.signal, read: this.#read })
    } catch (thrown) {
      performing = Promise.reject(thrown)
    }
    performing.then(land, (thrown: unknown) => land({ thrown }))
  }

  abort(call: CallId): void {
    const key = call.toString()
    this.#flights.get(key)?.controller.abort()
    this.#flights.delete(key)
  }

  close(): void {
    for (const flight of this.#flights.values()) flight.controller.abort()
    this.#flights.clear()
  }
}
