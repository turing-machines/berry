import { Address } from "./address.ts"
import { Block } from "./block.ts"
import { canonicalBytes, isJsonObject, parseCanonical, type Json } from "./canonical.ts"

/** A head is a named pointer; its name is opaque to the history. */
const HEAD_NAME = /^[\x21-\x7e]{1,256}$/

/** One head moved by a commit. `before` absent means the head is new; `after` absent means it is removed. */
export type Move = Readonly<{ head: string; before: Address | undefined; after: Address | undefined }>

const spell = (address: Address | undefined): Json => address === undefined ? null : address.toString()

const read = (value: Json | undefined, field: string): Address | undefined => {
  if (value === null) return undefined
  if (typeof value !== "string") throw new Error(`a commit's ${field} is not an address`)
  return Address.parse(value)
}

/** A transaction of the machine: a block that names the previous commit and the heads it moves.
 * Every address its data names is one of its edges, and every edge is named. */
export class Commit {
  readonly parent: Address | undefined
  readonly moves: readonly Move[]
  readonly block: Block

  constructor(parent: Address | undefined, moves: readonly Move[]) {
    if (moves.length === 0) throw new Error("a commit moves at least one head")
    const sorted = [...moves].sort((left, right) => left.head < right.head ? -1 : left.head > right.head ? 1 : 0)
    for (const [at, move] of sorted.entries()) {
      if (!HEAD_NAME.test(move.head)) throw new Error(`invalid head name: ${JSON.stringify(move.head)}`)
      if (at > 0 && sorted[at - 1]!.head === move.head) throw new Error(`a commit moves head ${move.head} twice`)
      if (Address.same(move.before, move.after)) throw new Error(`a commit's move of ${move.head} changes nothing`)
    }
    this.parent = parent
    this.moves = Object.freeze(sorted.map(move => Object.freeze({ ...move })))
    const data = { commit: { parent: spell(parent), moves: this.moves.map(move => ({ head: move.head, before: spell(move.before), after: spell(move.after) })) } }
    const edges = [parent, ...this.moves.flatMap(move => [move.before, move.after])].filter((edge): edge is Address => edge !== undefined)
    this.block = new Block(canonicalBytes(data), edges)
  }

  /** Reads a block as a commit; anything that is not exactly a commit's one encoding is refused. */
  static decode(block: Block): Commit {
    const value = parseCanonical(block.data())
    if (!isJsonObject(value) || Object.keys(value).length !== 1 || !isJsonObject(value["commit"])) throw new Error("a block is not a commit")
    const body = value["commit"]
    const moves = body["moves"]
    if (!Array.isArray(moves)) throw new Error("a commit's moves are not a list")
    const commit = new Commit(read(body["parent"], "parent"), moves.map((move: Json) => {
      if (!isJsonObject(move) || typeof move["head"] !== "string") throw new Error("a commit's move is malformed")
      return { head: move["head"], before: read(move["before"], "before"), after: read(move["after"], "after") }
    }))
    if (!commit.block.equals(block)) throw new Error("a block is not a commit's canonical encoding")
    return commit
  }

  get address(): Address {
    return this.block.address
  }
}
