import {readTokenUsage} from '../models/usage.ts'
import {isObject} from '../../utils/object.ts'

type TokenCounters = Readonly<{
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedTokens: number
  lastInputTokens: number
  lastInputCapacity?: number
}>

type RecordedTokens = Readonly<{inputTokens: number; totalTokens: number; cachedTokens?: number; inputCapacity?: number}>

// Single owner for hierarchical token accounting. Every Call tracks its own
// subtree total and rolls recorded usage up to the root session meter.
export class TokenBudget {
  readonly #parent: TokenBudget | undefined
  readonly #meter: {inputTokens: number; outputTokens: number; totalTokens: number; cachedTokens: number; lastInputTokens: number; lastInputCapacity?: number} =
    {inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedTokens: 0, lastInputTokens: 0}
  #recorded = false

  constructor(parent?: TokenBudget) {
    this.#parent = parent
    Object.freeze(this)
  }

  get recorded(): boolean {return this.#recorded}

  get used(): TokenCounters {return Object.freeze({...this.#meter})}

  delegate(): TokenBudget {
    return new TokenBudget(this)
  }

  record(usage: RecordedTokens): void {
    const output = usage.totalTokens - usage.inputTokens
    const cached = usage.cachedTokens !== undefined && usage.cachedTokens >= 0 && usage.cachedTokens <= usage.inputTokens ? usage.cachedTokens : 0
    for (let scope: TokenBudget | undefined = this; scope; scope = scope.#parent) {
      scope.#meter.inputTokens += usage.inputTokens
      scope.#meter.outputTokens += output
      scope.#meter.totalTokens += usage.totalTokens
      scope.#meter.cachedTokens += cached
      scope.#meter.lastInputTokens = usage.inputTokens
      if (usage.inputCapacity !== undefined) scope.#meter.lastInputCapacity = usage.inputCapacity
      scope.#recorded = true
    }
  }
}

export function extractRecordedTokens(value: unknown): RecordedTokens | null {
  if (!isObject(value)) return null
  const usage = readTokenUsage(value.usage)
  if (!usage) return null
  const rawCapacity = value.inputCapacity
  const inputCapacity = typeof rawCapacity === 'number' && Number.isSafeInteger(rawCapacity) && rawCapacity > 0 ? rawCapacity : undefined
  return {...usage, ...(inputCapacity !== undefined && {inputCapacity})}
}
