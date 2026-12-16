export class CallBudgetExhausted extends Error {
  readonly reason = 'CALL_BUDGET_EXHAUSTED'
  constructor(scope: string, used: number, limit: number, requested: number) {
    super(`Runtime call budget exhausted for ${scope}: ${used} of ${limit} calls used or reserved, ${requested} more requested. `
      + 'Each routine, model or tool invocation spends a call. Split the task into smaller requests or reduce repeated calls before running it again.')
  }
}

export class Budget {
  readonly limit: number
  readonly #parent: Budget | undefined
  readonly inputRevision: number
  #meter = {used: 0}

  constructor(limit: number, parent?: Budget, inputRevision = parent?.inputRevision ?? 0) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Set the call allowance to a positive whole number.')
    if (parent && limit > parent.limit) throw new RangeError(`Requested ${limit} calls. Set the delegated allowance at or below the parent limit of ${parent.limit} calls.`)
    this.limit = limit
    this.#parent = parent
    this.inputRevision = inputRevision
    Object.freeze(this)
  }

  get used(): number {return this.#meter.used}

  delegate(limit?: number): Budget {
    return limit === undefined ? this : new Budget(limit, this)
  }

  sharesAllowance(other: Budget): boolean {
    return this.inputRevision === other.inputRevision && this.#meter === other.#meter
  }

  // A new external input has its own meter. Explicitly delegated meters
  // keep their identities so overlapping requests cannot replenish a grant.
  nextInput(revision: number): Budget {
    if (!Number.isSafeInteger(revision) || revision <= this.inputRevision) throw new Error('Invalid external input revision')
    return this.#parent ? this.#parent.nextInput(revision) : new Budget(this.limit, undefined, revision)
  }

  forInput(input: Budget): Budget {
    if (this.inputRevision === input.inputRevision) return this
    if (!this.#parent) return input
    const grant = new Budget(this.limit, this.#parent.forInput(input))
    grant.#meter = this.#meter
    return grant
  }

  get #available(): number {return this.limit - this.used}

  get #limitingScope(): Budget {
    let limiting: Budget = this
    for (let scope = this.#parent; scope; scope = scope.#parent) {
      if (scope.#available <= limiting.#available) limiting = scope
    }
    return limiting
  }

  get remaining(): number {
    return this.#limitingScope.#available
  }

  check(count = 1): void {
    if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('Request at least one whole runtime call.')
    const scope = this.#limitingScope
    if (count > scope.#available) {
      const owner = scope.#parent ? 'the delegated call allowance' : scope.inputRevision ? 'this session input' : 'session startup'
      throw new CallBudgetExhausted(owner, scope.used, scope.limit, count)
    }
  }

  consume(count = 1): void {
    this.check(count)
    for (let scope: Budget | undefined = this; scope; scope = scope.#parent) scope.#meter.used += count
  }

  // Only the confirmed unused portion of an accepted reservation is returned.
  refund(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > this.#meter.used) throw new Error('Invalid budget refund')
    for (let scope: Budget | undefined = this; scope; scope = scope.#parent) scope.#meter.used -= count
  }
}
