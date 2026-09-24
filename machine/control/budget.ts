import type { Json } from "../history/canonical.ts"

/** Amounts per unit: calls, or any unit an executor reports with a result. */
export type Amounts = Readonly<{ [unit: string]: number }>

export const amounts = (value: unknown, what: string): Amounts => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${what} is not a map of amounts`)
  for (const [unit, amount] of Object.entries(value)) {
    if (unit.length === 0 || !Number.isSafeInteger(amount) || (amount as number) < 0) throw new Error(`${what}: ${unit} is not a non-negative integer`)
  }
  return Object.freeze({ ...(value as Amounts) })
}

export const addAmounts = (left: Amounts, right: Amounts): Amounts => {
  const sum: { [unit: string]: number } = { ...left }
  for (const [unit, amount] of Object.entries(right)) sum[unit] = (sum[unit] ?? 0) + amount
  return Object.freeze(sum)
}

export const amountsJson = (value: Amounts): Json => Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : 1))

/** Limits per unit over a session tree. A child is born with what its parent has left, and every call is
 * admitted only while the session and each of its ancestors has budget left. Units without a limit are free. */
export class Budget {
  readonly #limits: Amounts

  constructor(limits: Amounts) {
    this.#limits = amounts(limits, "a budget")
  }

  static fromJson(value: Json): Budget {
    return new Budget(amounts(value, "a budget"))
  }

  limit(unit: string): number | undefined {
    return this.#limits[unit]
  }

  /** The first unit that refuses `cost` more after `spent`: a unit refuses once it is spent to its limit, or when
   * the cost would pass the limit. A unit an executor reports afterwards can overshoot by one call's usage. */
  refuses(spent: Amounts, cost: Amounts): string | undefined {
    for (const [unit, limit] of Object.entries(this.#limits).sort(([left], [right]) => left < right ? -1 : 1)) {
      const used = spent[unit] ?? 0
      if (used >= limit || used + (cost[unit] ?? 0) > limit) return unit
    }
    return undefined
  }

  /** What is left after `spent`: the budget a child is born with. */
  remaining(spent: Amounts): Budget {
    return new Budget(Object.fromEntries(Object.entries(this.#limits).map(([unit, limit]) => [unit, Math.max(0, limit - (spent[unit] ?? 0))])))
  }

  toJson(): Json {
    return amountsJson(this.#limits)
  }
}
