import {randomUUID} from 'node:crypto'
import {Content} from '../runtime/memory/content.ts'
import {reportedTokens} from '../adapters/models/usage.ts'
import type {State, StateEntry} from '../runtime/history/state.ts'
import type {Value} from '../runtime/memory/value.ts'
import {finiteReserve, modelCost, type Cost} from '../adapters/models/cost.ts'
import {modelPricing, type ModelPricing} from '../adapters/models/pricing.ts'
import {addUSD, atLeastUSD, reportedUSD, subtractUSD} from '../utils/money.ts'
import {isObject} from '../utils/object.ts'
import type {ModelFunding} from '../adapters/models/funding.ts'

type Balance = Readonly<{count: number; completed: number; unpriced: number; usd: string; held: string; exceeded: boolean; closed: boolean}>
type Allocation = Balance & Readonly<{budget: string; attempts: number | null}>
type Dispatch = Readonly<{session: string; call: string; attempt?: number; operation: string; model: string; tariff: ModelPricing;
  source: string; observed_at: string; ceiling: string; capacity: Readonly<{input: number; output?: number}>}>
type Receipt = Readonly<{dispatch: Dispatch; sequence: number; account?: string; usage?: Value; cost?: Cost}>

const empty: Balance = {count: 0, completed: 0, unpriced: 0, usd: '0', held: '0', exceeded: false, closed: false}

export function evaluationCost(operation: string, tariff: ModelPricing, usage: Value, basis?: 'not_charged'): Cost {
  if (basis === 'not_charged' && usage === null) return {basis, usd: '0'}
  const billed = isObject(usage) ? reportedUSD(usage.cost) : null
  return billed === null ? modelCost(operation, tariff, usage)
    : {basis: 'provider_reported', usd: billed, quantities: {reported_usd: Number(billed)}}
}

// Every dispatch reserves against the payer before provider I/O. A subject's
// accounting row is updated in the same commit as the experiment balance.
export class ModelAllowance {
  readonly #state: State
  readonly #account: string
  readonly #writer: {tail: Promise<unknown>}

  private constructor(state: State, account = 'allocation', writer = {tail: Promise.resolve<unknown>(undefined)}) {
    this.#state = state
    this.#account = account
    this.#writer = writer
  }

  static async open(state: State, budget?: string, attempts: number | null = null) {
    if (budget !== undefined) budget = addUSD(budget, '0')
    if (attempts !== null && (!Number.isSafeInteger(attempts) || attempts < 1)) throw new Error('Invalid model attempt allowance')
    const entry = (await state.read(['allocation'])).entries[0]!
    if (entry.version === 0) {
      if (budget === undefined) throw new Error('Missing retained model allowance')
      await state.write({request: randomUUID(), expected: null, changes: [{key: entry.key, version: 0, value: {...empty, budget, attempts}}]})
    } else if (budget !== undefined) {
      const original = entry.value as Allocation
      if (original.budget !== budget || original.attempts !== attempts) throw new Error('Model allowance differs from the accepted budget')
    }
    return new ModelAllowance(state)
  }

  async subject(id: string) {
    const key = 'subject/' + id
    await this.#state.write({request: randomUUID(), expected: null, changes: [{key, version: 0, value: empty}]})
    return new ModelAllowance(this.#state, key, this.#writer)
  }

  observe(pending = 0) {return ModelAllowance.read(this.#state, pending, this.#account)}

  // Reading cannot initialize a missing ledger as an unused budget.
  static async read(state: State, pending = 0, account = 'allocation') {
    const {entries} = await state.read(account === 'allocation' ? [account] : ['allocation', account])
    const payer = entries.find(entry => entry.key === 'allocation')?.value as Allocation | null
    const total = entries.find(entry => entry.key === account)?.value as Balance | null
    if (!payer || !total) throw new Error('Missing retained model allowance')
    const outstanding = total.count - total.completed
    const unknown = total.unpriced + Math.max(0, outstanding - pending)
    return {finalized: total.closed, usage: {usd: total.usd, budget_estimate_usd: addUSD(total.usd, total.held), reserved_usd: total.held,
      completed: total.completed, outstanding, pending, unknown, uncovered: total.exceeded ? unknown : 0,
      unpriced: total.unpriced, stopped: payer.exceeded || atLeastUSD(payer.usd, payer.budget)}}
  }

  // Final collection fences subsequent writers, including another handle
  // that opened before shutdown. Unknown original attempts keep their holds.
  async close() {
    await this.#writer.tail
    const entry = (await this.#state.read([this.#account])).entries[0]!
    if (!entry.version) throw new Error('Missing retained model allowance')
    const total = entry.value as Balance
    if (!total.closed) await this.#state.write({request: randomUUID(), expected: null,
      changes: [{key: entry.key, version: entry.version, value: {...total, closed: true}}]})
  }

  async reserve(session: string, call: string, model: Readonly<Record<string, unknown>>, maxOutputTokens?: number, attempt = 1) {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('Invalid model dispatch attempt')
    const tariff = modelPricing(model)
    const reserve = finiteReserve(model, tariff, maxOutputTokens === undefined ? undefined : {input: Number(model.context_length), output: maxOutputTokens})
    if (!reserve) return null
    if (typeof model.operation !== 'string' || typeof model.id !== 'string'
      || typeof model.source !== 'string' || typeof model.observed_at !== 'string') throw new Error('A dated finite model tariff is required')
    const dispatch: Dispatch = {session, call, ...(attempt > 1 && {attempt}), operation: model.operation, model: model.id, tariff, source: model.source,
      observed_at: model.observed_at, ceiling: reserve.usd, capacity: reserve.capacity}
    // Control alone schedules a subsequent attempt after a confirmed refusal.
    // Its new request needs independent funds. The original call keeps its receipt.
    const key = new Content(attempt === 1 ? [session, call] : [session, call, attempt], 8192).ref
    const admitted = await this.#change(key, (total, entry) => {
      if (total.closed || entry.version) return null
      const held = addUSD(total.held, reserve.usd)
      if (total.exceeded || total.attempts !== null && total.count >= total.attempts || !atLeastUSD(total.budget, addUSD(total.usd, held)))
        return null
      return {post: balance => ({...balance, count: balance.count + 1, held: addUSD(balance.held, reserve.usd)}),
        value: {dispatch, sequence: total.count + 1}}
    })
    return admitted ? key : null
  }

  async receipts() {
    const calls = []
    let after: string | null = null
    do {
      const page = await this.#state.list(after, 64)
      for (const entry of page.entries) {
        if (entry.key === 'allocation' || entry.key.startsWith('subject/')) continue
        const {dispatch, sequence, usage, cost, account} = entry.value as Receipt
        if (this.#account !== 'allocation' && account !== this.#account) continue
        const tokens = reportedTokens(usage)
        calls.push({sequence, key: entry.key, id: dispatch.call, session: dispatch.session, attempt: dispatch.attempt ?? 1,
          model: dispatch.model, operation: dispatch.operation, usd: cost?.usd ?? dispatch.ceiling,
          basis: cost?.usd == null ? 'reservation' : cost.basis,
          ...(tokens?.input_tokens != null && {inputTokens: tokens.input_tokens}),
          ...(tokens?.output_tokens != null && {outputTokens: tokens.output_tokens})})
      }
      after = page.next
    } while (after !== null)
    return calls.sort((left, right) => left.sequence - right.sequence)
  }

  async settle(key: string, usage: Value, basis?: 'not_charged') {
    const settled = await this.#change(key, (total, entry) => {
      const original = entry.value as Receipt | null
      if (total.closed) throw new Error('Model allowance is closed')
      if (!original || Object.hasOwn(original, 'usage')) throw new Error('No unsettled model dispatch')
      const {dispatch} = original
      if ((original.account ?? 'allocation') !== this.#account) throw new Error('Model dispatch belongs to a different account')
      const cost = evaluationCost(dispatch.operation, dispatch.tariff, usage, basis)
      const tokens = reportedTokens(usage)
      const exceeded = (tokens?.input_tokens ?? 0) > dispatch.capacity.input
        || dispatch.capacity.output !== undefined && (tokens?.output_tokens ?? 0) > dispatch.capacity.output
        || cost.usd !== null && !atLeastUSD(dispatch.ceiling, cost.usd)
      return {post: balance => ({...balance, completed: balance.completed + 1, exceeded: balance.exceeded || exceeded,
        ...(cost.usd === null ? {unpriced: balance.unpriced + 1} : {held: subtractUSD(balance.held, dispatch.ceiling), usd: addUSD(balance.usd, cost.usd)})}),
        value: {...original, usage, cost}}
    })
    if (!settled) throw new Error('Model allowance is closed')
  }

  funding(model: Readonly<Record<string, unknown>>, disposed?: () => void): ModelFunding {
    return async (ctx, maxOutputTokens) => {
      const key = await this.reserve(ctx.sessionId, ctx.id, model, maxOutputTokens, ctx.attempt)
      return key === null ? null : {settle: (usage, basis) => this.settle(key, usage, basis), [Symbol.dispose]() {disposed?.()}}
    }
  }

  // The serial writer avoids local contention. State versions also refuse a
  // conflicting writer at storage, before it can dispatch or release a hold.
  #change(key: string, decide: (total: Allocation, entry: StateEntry) => {post(balance: Balance): Balance; value: Receipt} | null): Promise<boolean> {
    const work = this.#writer.tail.then(async () => {
      const scoped = this.#account !== 'allocation'
      const {entries} = await this.#state.read(scoped ? ['allocation', key, this.#account] : ['allocation', key])
      const allocation = entries.find(entry => entry.key === 'allocation')!, receipt = entries.find(entry => entry.key === key)!
      if (!allocation.version) throw new Error('Missing retained model allowance')
      const change = decide(allocation.value as Allocation, receipt)
      if (!change) return false
      const changes: {key: string; version: number; value: Value}[] = [
        {key: allocation.key, version: allocation.version, value: change.post(allocation.value as Allocation)},
        {key, version: receipt.version, value: scoped ? {...change.value, account: this.#account} : change.value}]
      if (scoped) {
        const account = entries.find(entry => entry.key === this.#account)!
        const balance = account.value as Balance
        if (balance.closed) return false
        changes.push({key: account.key, version: account.version, value: change.post(balance)})
      }
      await this.#state.write({request: randomUUID(), expected: null, changes})
      return true
    })
    this.#writer.tail = work.catch(() => {})
    return work
  }
}
