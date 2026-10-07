import type {Tool, ToolResult} from './control/tool.ts'
import {State} from './history/state.ts'
import {address, type Json} from './memory/value.ts'
import type {ModelAccounting} from './models/accounting.ts'
import type {ModelDescriptor} from './models/descriptor.ts'
import type {ResponseScope} from './models/session.ts'
import {addUSD, subtractUSD, atLeastUSD, modelCost, sessionReserve, type Cost} from './models/cost.ts'
import {isObject} from '../utils/object.ts'

const namespace = 'model-usage'
type Totals = {usd: string; completed: number; unpriced: number; outstanding: number; since: number;
  provisional_usd?: string; reserved_usd?: string; covered?: number}
type Receipt = {connection: string; descriptor: string; threshold: string | null; cost: Cost | null;
  pricing: {rates: ModelDescriptor['pricing']; source: string; observed_at: string};
  reservation?: {usd: string; valid: boolean};
  observations?: readonly Readonly<{id: string; evidence: Json; cost: Cost; provisional_usd?: string}>[]}

// One accounting owner for all configured model operations. State owns durable
// storage; the ordinary Tool outcome remains the complete provider evidence.
export class Usage implements ModelAccounting {
  readonly #state: State
  readonly #budget: string | null
  readonly #since: number
  readonly #active = new Map<string, boolean>()
  readonly #covered = new Set<string>()
  #tail: Promise<unknown> = Promise.resolve()

  constructor(state: State, since: number, budgetUSD?: string) {
    this.#state = state
    this.#since = since
    this.#budget = budgetUSD === undefined ? null : addUSD(budgetUSD, '0')
  }

  async read(): Promise<Json> {
    return this.#serial(async () => {
      const totals = await this.#totals()
      const unknown = this.#unknown(totals.value)
      return {...totals.value, pending: this.#active.size, unknown, budget_usd: this.#budget,
        uncovered: this.#uncovered(totals.value), budget_estimate_usd: this.#estimate(totals.value),
        basis: 'catalog_estimate', currency: 'USD',
        stopped: !this.#allowed(totals.value),
        scope: 'Model dispatches recorded since the accounting revision in this machine generation. Earlier history is not included.',
        policy: 'Stops new dispatches at the estimated threshold or after an uncovered unknown charge. Explicit conservative session profiles hold a catalog capacity reservation and retain provisional amounts separately from reported estimates. Loss remains uncovered. In-flight work may exceed the threshold. This is not an invoice or a hard spending cap.'}
    })
  }

  bind(descriptor: ModelDescriptor, operation: Tool, scope?: ResponseScope): Tool {
    // Capture methods now, like ModelCatalog: later mutation cannot replace an
    // accepted operation behind its descriptor identity.
    const execute = operation.execute.bind(operation), recover = operation.recover?.bind(operation)
    return {...operation, execute: async (args, call) => {
      const refused = await this.#serial(async () => {
        call.signal.throwIfAborted()
        const held = await this.#state.get(namespace, address(call.id))
        if (held.version) return this.#refusal('This call already has a dispatch receipt; it must not be dispatched again')
        const totals = await this.#totals()
        const unknown = this.#unknown(totals.value)
        const reserve = sessionReserve(descriptor)
        if (descriptor.operation === 'generation' && descriptor.interaction === 'session' && descriptor.session.budget && reserve === undefined)
          return this.#refusal('This session requires supported original catalog tariffs and capacities for conservative budget admission')
        const estimated = addUSD(this.#estimate(totals.value), reserve ?? '0')
        if (!this.#allowed(totals.value) || this.#budget !== null && !atLeastUSD(this.#budget, estimated))
          return this.#refusal(`Model dispatch stopped before input: reported estimate USD ${totals.value.usd}, budget exposure including this reservation USD ${estimated}, threshold USD ${this.#budget}, unknown charges ${unknown}, uncovered ${this.#uncovered(totals.value)}. Inspect the original usage receipts and host budget before admitting new work.`)
        await this.#state.setBatch([
          {namespace, key: 'total', version: totals.version, value: {...totals.value, outstanding: totals.value.outstanding + 1,
            ...(reserve !== undefined ? {reserved_usd: addUSD(totals.value.reserved_usd ?? '0', reserve)} : {})}},
          {namespace, key: address(call.id), version: 0, value: {connection: descriptor.connection, descriptor: address(descriptor),
            pricing: {rates: descriptor.pricing, source: descriptor.source, observed_at: descriptor.observed_at}, threshold: this.#budget, cost: null,
            ...(scope ? {response: scope} : {}), ...(reserve !== undefined ? {reservation: {usd: reserve, valid: true}} : {})}},
        ], call.signal)
        this.#active.set(call.id, false)
        return undefined
      })
      if (refused) return refused
      try {
        const result = await execute(args, call)
        await this.#settle(call.id, descriptor, result)
        return result
      } finally { this.#active.delete(call.id); this.#covered.delete(call.id) }
    }, ...(recover ? {recover: async (args: unknown, call: Parameters<Tool['execute']>[1]) => {
      const held = await this.#state.get(namespace, address(call.id))
      if (!held.value || (held.value as Receipt).connection !== descriptor.connection) return undefined
      const result = await recover(args, call)
      if (result !== undefined) await this.#settle(call.id, descriptor, result)
      return result
    }} : {})}
  }

  observe(descriptor: ModelDescriptor, call: string, id: string, result: ToolResult): Promise<boolean> {
    return this.#serial(async () => {
      const held = await this.#state.get(namespace, address(call)), receipt = held.value as Receipt
      if (!this.#active.has(call) || !receipt || receipt.cost !== null || receipt.descriptor !== address(descriptor)
        || descriptor.operation !== 'generation' || descriptor.interaction !== 'session' || descriptor.session.metering !== 'session')
        throw new Error('Usage observation requires its original active continuous dispatch')
      if (!id || id.length > 128) throw new Error('Invalid usage observation identity')
      const observations = receipt.observations ?? [], previous = observations.find(item => item.id === id)
      if (previous && address(previous.evidence) !== address(result.content)) throw new Error('Conflicting usage observation identity')
      if (!previous) {
        if (observations.length >= descriptor.session.max_responses + (descriptor.session.continuation ? 4 : 0)) throw new Error('Usage observation allowance exhausted')
        const cost = modelCost({...descriptor, pricing: receipt.pricing.rates}, isObject(result.content) ? result.content.usage : undefined)
        const estimate = receipt.reservation
          ? sessionReserve({...descriptor, pricing: receipt.pricing.rates}, isObject(result.content) ? result.content.usage : undefined) : undefined
        const provision = cost.usd === null ? estimate : undefined
        const reservation = receipt.reservation && {...receipt.reservation,
          valid: receipt.reservation.valid && estimate !== undefined && (cost.usd === null || atLeastUSD(receipt.reservation.usd, cost.usd))}
        const totals = await this.#totals()
        await this.#state.setBatch([
          {namespace, key: 'total', version: totals.version, value: {...totals.value, usd: addUSD(totals.value.usd, cost.usd ?? '0'),
            ...(provision !== undefined ? {provisional_usd: addUSD(totals.value.provisional_usd ?? '0', provision)} : {})}},
          {namespace, key: address(call), version: held.version, value: {...receipt, ...(reservation ? {reservation} : {}),
            observations: [...observations, {id, evidence: result.content, cost, ...(provision !== undefined ? {provisional_usd: provision} : {})}]}},
        ])
        if (cost.usd === null) this.#active.set(call, true)
        if (reservation?.valid) this.#covered.add(call)
        else this.#covered.delete(call)
        if (reservation && !reservation.valid) {this.#active.set(call, true); return false}
      }
      const totals = await this.#totals()
      return receipt.reservation?.valid !== false && this.#allowed(totals.value)
    })
  }

  async #settle(id: string, descriptor: ModelDescriptor, result: ToolResult): Promise<void> {
    await this.#serial(async () => {
      const held = await this.#state.get(namespace, address(id)), receipt = held.value as Receipt
      if (!receipt || receipt.connection !== descriptor.connection) throw new Error('Model result has no matching dispatch receipt')
      if (receipt.cost !== null) return
      // Recovery settles the original dispatch at its retained tariff. A later
      // observation cannot reprice work or create another accounting receipt.
      const continuous = descriptor.operation === 'generation' && descriptor.interaction === 'session' && descriptor.session.metering === 'session'
      const cost = continuous ? {usd: null, reason: 'Observed response charges are retained individually; continuous input outside those reported responses has no complete provider receipt'} as const
        : receipt.pricing ? modelCost({...descriptor, pricing: receipt.pricing.rates}, isObject(result.content) ? result.content.usage : undefined)
        : {usd: null, reason: 'The original dispatch has no retained price observation'} as const
      const totals = await this.#totals()
      const reserved = receipt.reservation
      const covered = reserved?.valid === true && !result.isError
      await this.#state.setBatch([
        {namespace, key: 'total', version: totals.version, value: {...totals.value,
          usd: addUSD(totals.value.usd, cost.usd ?? '0'), completed: totals.value.completed + 1,
          ...(reserved ? {reserved_usd: subtractUSD(totals.value.reserved_usd ?? '0', reserved.usd),
            provisional_usd: addUSD(totals.value.provisional_usd ?? '0', reserved.usd),
            covered: (totals.value.covered ?? 0) + (covered ? 1 : 0)} : {}),
          unpriced: totals.value.unpriced + (cost.usd === null ? 1 : 0), outstanding: totals.value.outstanding - 1}},
        {namespace, key: address(id), version: held.version, value: {...receipt, cost,
          ...(reserved ? {provisional_usd: reserved.usd, covered,
            provision_reason: 'Conservative catalog capacity estimate for unreported final input or response; actual charge remains unknown'} : {}),
          ...('response' in receipt ? {evidence: result.content} : {})}},
      ])
      this.#active.delete(id)
      this.#covered.delete(id)
    })
  }

  #unknown(totals: Totals): number {
    return totals.unpriced + totals.outstanding - [...this.#active.values()].filter(uncertain => !uncertain).length
  }
  #uncovered(totals: Totals): number {
    return this.#unknown(totals) - (totals.covered ?? 0) - [...this.#covered].filter(id => this.#active.get(id) === true).length
  }
  #estimate(totals: Totals): string {return addUSD(addUSD(totals.usd, totals.provisional_usd ?? '0'), totals.reserved_usd ?? '0')}
  #allowed(totals: Totals): boolean {
    return this.#budget === null || this.#uncovered(totals) === 0 && !atLeastUSD(this.#estimate(totals), this.#budget)
  }

  async #totals(): Promise<{version: number; value: Totals}> {
    const held = await this.#state.get(namespace, 'total')
    return {version: held.version, value: held.value as Totals ?? {usd: '0', completed: 0, unpriced: 0, outstanding: 0, since: this.#since}}
  }
  #refusal(message: string): ToolResult { return {isError: true, content: {error: {type: 'spending_threshold', message}}} }
  #serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation)
    this.#tail = result.catch(() => {})
    return result
  }
}
