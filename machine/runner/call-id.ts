import { Address } from "../history/address.ts"

/** The identity of a call: the step that made it and its slot among that step's outgoing entries.
 * Its text is the idempotency key a handler receives, the same on every retry. */
export class CallId {
  readonly step: Address
  readonly slot: number

  constructor(step: Address, slot: number) {
    if (!Number.isSafeInteger(slot) || slot < 0) throw new Error("a call's slot is a non-negative integer")
    this.step = step
    this.slot = slot
  }

  static parse(text: string): CallId {
    const [step, slot, ...rest] = text.split(":")
    if (step === undefined || slot === undefined || rest.length > 0 || !/^\d+$/.test(slot)) throw new Error(`invalid call id: ${text}`)
    return new CallId(Address.parse(step), Number(slot))
  }

  equals(other: CallId): boolean {
    return this.slot === other.slot && this.step.equals(other.step)
  }

  toString(): string {
    return `${this.step}:${this.slot}`
  }
}
