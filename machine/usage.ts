import type {Tool, ToolResult} from './control/tool.ts'
import {State} from './history/state.ts'
import {address, type Json} from './memory/value.ts'
import type {ModelAccounting, ModelDescriptor} from './models/catalog.ts'
import {addUSD, atLeastUSD, modelCost, type Cost} from './models/cost.ts'
import {isObject} from '../utils/object.ts'

const namespace = 'model-usage'
type Totals = {usd: string; completed: number; unpriced: number; outstanding: number; since: number}
type Receipt = {connection: string; descriptor: string; threshold: string | null; cost: Cost | null}

// One accounting owner for all configured model operations. State owns durable
// storage; the ordinary Tool outcome remains the complete provider evidence.
export class Usage implements ModelAccounting {
  readonly #state: State
  readonly #budget: string | null
  readonly #since: number
  readonly #active = new Set<string>()
  #tail: Promise<unknown> = Promise.resolve()

  constructor(state: State, since: number, budgetUSD?: string) {
    this.#state = state
    this.#since = since
    this.#budget = budgetUSD === undefined ? null : addUSD(budgetUSD, '0')
  }

  async read(): Promise<Json> {
    return this.#serial(async () => {
      const totals = await this.#totals()
      const unknown = totals.value.unpriced + totals.value.outstanding - this.#active.size
      return {...totals.value, pending: this.#active.size, unknown, budget_usd: this.#budget,
        basis: 'catalog_estimate', currency: 'USD',
        stopped: this.#budget !== null && (unknown > 0 || atLeastUSD(totals.value.usd, this.#budget)),
        scope: 'Model dispatches recorded since the accounting revision in this machine generation. Earlier history is not included.',
        policy: 'Stops new dispatches at the estimated threshold or after an unknown charge. In-flight requests may exceed the threshold. This is not an invoice or a hard spending cap.'}
    })
  }

  bind(descriptor: ModelDescriptor, operation: Tool): Tool {
    // Capture methods now, like ModelCatalog: later mutation cannot replace an
    // accepted operation behind its descriptor identity.
    const execute = operation.execute.bind(operation), recover = operation.recover?.bind(operation)
    return {...operation, execute: async (args, call) => {
      const refused = await this.#serial(async () => {
        call.signal.throwIfAborted()
        const held = await this.#state.get(namespace, address(call.id))
        if (held.version) return this.#refusal('This call already has a dispatch receipt; it must not be dispatched again')
        const totals = await this.#totals()
        const unknown = totals.value.unpriced + totals.value.outstanding - this.#active.size
        if (this.#budget !== null && (unknown > 0 || atLeastUSD(totals.value.usd, this.#budget)))
          return this.#refusal(`Model dispatch stopped before contacting the provider: estimated USD ${totals.value.usd}, threshold USD ${this.#budget}, unknown charges ${unknown}. The owner must review usage and change or remove the host threshold to continue.`)
        await this.#state.setBatch([
          {namespace, key: 'total', version: totals.version, value: {...totals.value, outstanding: totals.value.outstanding + 1}},
          {namespace, key: address(call.id), version: 0, value: {connection: descriptor.connection, descriptor: address(descriptor), threshold: this.#budget, cost: null}},
        ], call.signal)
        this.#active.add(call.id)
        return undefined
      })
      if (refused) return refused
      try {
        const result = await execute(args, call)
        const cost = modelCost(descriptor, isObject(result.content) ? result.content.usage : undefined)
        await this.#serial(async () => {
          const totals = await this.#totals(), held = await this.#state.get(namespace, address(call.id))
          const receipt = held.value as Receipt
          await this.#state.setBatch([
            {namespace, key: 'total', version: totals.version, value: {...totals.value,
              usd: addUSD(totals.value.usd, cost.usd ?? '0'), completed: totals.value.completed + 1,
              unpriced: totals.value.unpriced + (cost.usd === null ? 1 : 0), outstanding: totals.value.outstanding - 1}},
            {namespace, key: address(call.id), version: held.version, value: {...receipt, cost}},
          ])
          this.#active.delete(call.id)
        })
        return result
      } finally { this.#active.delete(call.id) }
    }, ...(recover ? {recover} : {})}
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
