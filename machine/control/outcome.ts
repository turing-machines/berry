import type { Address } from "../record/address.ts"

export const OUTCOME_KINDS = ["result", "error", "deadline", "cancelled", "unknown"] as const
export type OutcomeKind = (typeof OUTCOME_KINDS)[number]

/** The one fate of a call. A result or an error carries a value; the others may carry a reason. */
export class Outcome {
  readonly kind: OutcomeKind
  readonly value: Address | undefined

  constructor(kind: OutcomeKind, value: Address | undefined) {
    if (!OUTCOME_KINDS.includes(kind)) throw new Error(`invalid outcome: ${kind}`)
    if ((kind === "result" || kind === "error") && value === undefined) throw new Error(`a ${kind} carries a value`)
    this.kind = kind
    this.value = value
  }
}
