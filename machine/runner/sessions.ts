import { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import type { History } from "../history/history.ts"
import { addAmounts, type Amounts } from "./budget.ts"
import type { CallId } from "./call-id.ts"
import { Session } from "./session.ts"

const PREFIX = "session/"

export const sessionHead = (id: Address): string => `${PREFIX}${id}`

/** Every session of the history, derived from the session heads: a disposable index, never the truth. */
export class Sessions {
  readonly #history: History
  readonly #all = new Map<string, Session>()
  readonly #children = new Map<string, Set<string>>()
  /** Each open child session by the id of the call it answers. */
  readonly #answering = new Map<string, Address>()

  constructor(history: History) {
    this.#history = history
    for (const [name] of history.heads()) if (name.startsWith(PREFIX)) this.refresh(Address.parse(name.slice(PREFIX.length)))
  }

  read = (address: Address): Block => {
    const block = this.#history.get(address)
    if (block === undefined) throw new Error(`the history lacks block ${address}`)
    return block
  }

  get(id: Address): Session | undefined {
    return this.#all.get(id.toString())
  }

  /** The child session opened by a call. */
  answering(call: CallId): Session | undefined {
    const id = this.#answering.get(call.toString())
    return id === undefined ? undefined : this.get(id)
  }

  all(): IterableIterator<Session> {
    return this.#all.values()
  }

  /** Derives a session again from its head after a commit touched it. */
  refresh(id: Address): Session {
    const head = this.#history.head(sessionHead(id))
    if (head === undefined) throw new Error(`session ${id} has no head`)
    const session = Session.derive(this.read, id, head)
    const key = id.toString()
    this.#all.set(key, session)
    if (session.parent !== undefined) {
      const siblings = this.#children.get(session.parent.toString()) ?? new Set<string>()
      siblings.add(key)
      this.#children.set(session.parent.toString(), siblings)
    }
    if (session.origin.parent !== undefined) this.#answering.set(session.origin.parent.toString(), id)
    return session
  }

  /** The session and every session above it, nearest first. */
  lineage(session: Session): Session[] {
    const chain = [session]
    for (let up = session.parent; up !== undefined;) {
      const parent = this.get(up)
      if (parent === undefined) throw new Error(`session ${session.id} names absent parent ${up}`)
      chain.push(parent)
      up = parent.parent
    }
    return chain
  }

  /** What a session and every session below it have spent. */
  treeSpent(session: Session): Amounts {
    let total = session.spent
    for (const child of this.#children.get(session.id.toString()) ?? []) total = addAmounts(total, this.treeSpent(this.#all.get(child)!))
    return total
  }
}
