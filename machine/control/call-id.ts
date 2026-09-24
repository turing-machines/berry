import { Address } from "../history/address.ts"

/** The identity of a call: the turn that made it and its slot among that turn's outgoing entries.
 * Its text is the idempotency key an executor receives, the same on every retry. */
export class CallId {
  readonly turn: Address
  readonly slot: number

  constructor(turn: Address, slot: number) {
    if (!Number.isSafeInteger(slot) || slot < 0) throw new Error("a call's slot is a non-negative integer")
    this.turn = turn
    this.slot = slot
  }

  static parse(text: string): CallId {
    const [turn, slot, ...rest] = text.split(":")
    if (turn === undefined || slot === undefined || rest.length > 0 || !/^\d+$/.test(slot)) throw new Error(`invalid call id: ${text}`)
    return new CallId(Address.parse(turn), Number(slot))
  }

  equals(other: CallId): boolean {
    return this.slot === other.slot && this.turn.equals(other.turn)
  }

  toString(): string {
    return `${this.turn}:${this.slot}`
  }
}
