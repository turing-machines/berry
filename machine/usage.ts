import type {Tool, ToolResult, ToolMetering} from './control/tool.ts'
import type {Binding} from './control/step.ts'
import {State} from './history/state.ts'
import {address, immutable, type Json} from './memory/value.ts'
import type {ModelAccounting} from './models/accounting.ts'
import type {ModelDescriptor} from './models/descriptor.ts'
import type {ResponseScope} from './models/session.ts'
import {modelCost, modelSessionReserve, finiteReserve, type Cost} from './models/cost.ts'
import {retryableModelResult} from './models/error.ts'
import {addUSD, subtractUSD, atLeastUSD, multiplyUSD} from './money.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {Logger, logError} from '../utils/log.ts'
import {tokenUsage} from './models/usage.ts'

const namespace = 'model-usage'
type Totals = {usd: string; completed: number; unpriced: number; outstanding: number; since: number;
  provisional_usd?: string; reserved_usd?: string; covered?: number; covered_outstanding?: number;
  account_quota_completed?: number; account_quota_outstanding?: number}
type Receipt = {connection: string; descriptor: string; threshold: string | null; cost: Cost | null;
  pricing: {rates: ModelDescriptor['pricing']; source: string; observed_at: string};
  funding?: 'account-quota';
  reservation?: {usd: string; valid: boolean};
  observations?: readonly Readonly<{id: string; evidence: Json; cost: Cost; provisional_usd?: string}>[]}
type ToolReceipt = {kind: 'tool'; connection: string; descriptor: string; tariff: ToolMetering['descriptor'];
  estimate: Readonly<Record<string, string>>; reservation?: {usd: string}; threshold: string | null; funding?: 'account-quota';
  cost: {usd: string | null; reason?: string; quantities?: Readonly<Record<string, string>>} | null;
  result?: ToolResult; evidence?: Json}

// One accounting owner for configured model and metered Tool operations. State owns durable
// storage; the ordinary Tool outcome remains the complete provider evidence.
export class Usage implements ModelAccounting {
  readonly #log: Logger
  readonly #state: State
  readonly #budget: string | null
  readonly #since: number
  readonly #active = new Map<string, {uncertain: boolean; funding?: 'account-quota'; ceiling?: true}>()
  readonly #covered = new Set<string>()
  #tail: Promise<unknown> = Promise.resolve()

  constructor(state: State, since: number, budgetUSD?: string, log = Logger.silent()) {
    this.#log = log.scope('usage')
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
        account_quota_unknown: this.#accountUnknown(totals.value),
        basis: 'catalog_estimate', currency: 'USD',
        stopped: !this.#allowed(totals.value),
        stopped_scope: 'local-monetary-dispatch',
        scope: 'Model and explicitly metered Tool dispatches recorded since the accounting revision in this machine generation. Earlier history and unmediated external spending are not included.',
        policy: 'The USD threshold stops locally rated monetary dispatches after its estimated limit or uncovered unknown charge. Explicit account-quota operations retain separate external accounting, never zero cost; their supplying account admits and settles quota. Conservative sessions hold catalog capacity reservations and retain provisional amounts separately. Loss remains unknown. In-flight work may exceed the threshold. This is not an invoice or a hard spending cap.'}
    })
  }

  // Called once when installing a concrete Tool implementation. Unmetered
  // bindings remain exact; changing a declared tariff changes this Target.
  bindTool(binding: Binding): Binding {
    if (!('tool' in binding)) return binding
    if (binding.tool.catalog) {
      const catalog = binding.tool.catalog, owner = binding
      binding = {...binding, tool: {...binding.tool, catalog: {...(catalog.ready ? {ready: catalog.ready.bind(catalog)} : {}), list: catalog.list.bind(catalog), resolve: (selection, definition) => {
        const selected = catalog.resolve(selection, definition)
        if (!selected) return undefined
        if (selected.catalog) throw new Error('A selected Tool cannot expose another catalog')
        const admitted = this.bindTool({id: owner.id, version: address({supplier: owner.version, selection}), tool: selected})
        if (!('tool' in admitted)) throw new Error('Selected operation must be a Tool')
        return admitted.tool
      }}}}
    }
    if (!binding.tool.metering) return binding
    const {metering, ...operation} = binding.tool
    const tariff = immutable(metering.descriptor)
    const funded = 'funding' in tariff
    if (funded ? tariff.funding !== 'account-quota' || !hasKeys(tariff, ['funding', 'source', 'observed_at', 'meters'])
      || !Array.isArray(tariff.meters) || tariff.meters.length > 16 || new Set(tariff.meters).size !== tariff.meters.length
      || tariff.meters.some(meter => typeof meter !== 'string' || !meter || meter.length > 256)
      : !hasKeys(tariff, ['currency', 'source', 'observed_at', 'rates'], ['reservation']) || tariff.currency !== 'USD'
      || tariff.reservation !== undefined && tariff.reservation !== 'ceiling'
      || !isObject(tariff.rates) || !Object.keys(tariff.rates).length || Object.keys(tariff.rates).length > 32
      || Object.keys(tariff.rates).some(unit => !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(unit))) throw new Error('Invalid Tool tariff')
    if (typeof tariff.source !== 'string' || !tariff.source || tariff.source.length > 2048
      || typeof tariff.observed_at !== 'string' || !tariff.observed_at || tariff.observed_at.length > 128) throw new Error('Invalid Tool tariff source')
    const rates = funded ? undefined : tariff.rates
    if (rates) for (const amount of Object.values(rates)) addUSD(amount, '0')
    const units = funded ? tariff.meters : Object.keys(tariff.rates)
    const ceiling = !funded && tariff.reservation === 'ceiling'
    const version = address({implementation: binding.version, metering: tariff}), descriptor = address({connection: binding.id, version})
    const estimate = metering.estimate.bind(metering), measure = metering.measure.bind(metering)
    const execute = binding.tool.execute.bind(binding.tool), recover = binding.tool.recover?.bind(binding.tool)
    const price = (quantities: Readonly<Record<string, string>>) => {
      if (!isObject(quantities) || Object.keys(quantities).length !== units.length
        || Object.keys(quantities).some(unit => !units.includes(unit))) throw new Error('Tool usage requires every declared unit exactly once')
      for (const quantity of Object.values(quantities)) addUSD(quantity, '0')
      return rates ? Object.entries(rates).reduce((usd, [unit, amount]) => addUSD(usd, multiplyUSD(amount, quantities[unit]!)), '0') : undefined
    }
    const settle = (id: string, result: ToolResult) => this.#serial(async () => {
      const held = await this.#state.get(namespace, address(id)), receipt = held.value as ToolReceipt
      if (!receipt || receipt.kind !== 'tool' || receipt.descriptor !== descriptor) throw new Error('Tool result has no matching original dispatch receipt')
      if (receipt.cost !== null) return
      let observation: ReturnType<ToolMetering['measure']>, cost: ToolReceipt['cost'], provisional: string | undefined
      try {
        observation = measure(result)
        if (observation) {
          if (hasKeys(observation, ['quantities', 'evidence']))
            cost = {usd: price(observation.quantities!) ?? null, quantities: immutable(observation.quantities!),
              ...(funded ? {reason: 'The supplying account owns quota admission and settlement; this machine does not price it in USD'} : {})}
          else if (!funded && hasKeys(observation, ['ceiling', 'evidence'])) {
            provisional = price(observation.ceiling!)
            cost = {usd: null, reason: 'The integration supplied only a bounded charge observation'}
          } else throw new Error('Invalid Tool usage observation')
          observation = immutable(observation)
        } else cost = {usd: null, reason: 'The integration supplied no complete usage receipt'}
      } catch {cost = {usd: null, reason: 'The integration supplied invalid or incomplete usage evidence'}; observation = undefined}
      const totals = await this.#totals()
      provisional = observation && provisional !== undefined ? provisional : ceiling && cost.usd === null ? receipt.reservation!.usd : undefined
      const covered = provisional !== undefined && cost.usd === null
      await this.#state.setBatch([
        {namespace, key: 'total', version: totals.version, value: {...totals.value,
          usd: addUSD(totals.value.usd, cost.usd ?? '0'), outstanding: totals.value.outstanding - 1, completed: totals.value.completed + 1,
          ...(receipt.reservation ? {reserved_usd: subtractUSD(totals.value.reserved_usd ?? '0', receipt.reservation.usd)} : {}),
          ...(funded ? {account_quota_completed: (totals.value.account_quota_completed ?? 0) + 1,
            account_quota_outstanding: (totals.value.account_quota_outstanding ?? 0) - 1} : {}),
          ...(ceiling ? {covered_outstanding: (totals.value.covered_outstanding ?? 0) - 1} : {}),
          ...(covered ? {covered: (totals.value.covered ?? 0) + 1,
            provisional_usd: addUSD(totals.value.provisional_usd ?? '0', provisional!)} : {}),
          unpriced: totals.value.unpriced + (cost.usd === null ? 1 : 0)}},
        {namespace, key: address(id), version: held.version, value: {...receipt, cost, result,
          ...(covered ? {covered: true, provisional_usd: provisional!} : {}),
          ...(observation?.ceiling ? {ceiling: observation.ceiling} : {}),
          ...(observation ? {evidence: observation.evidence} : {})}},
      ])
      this.#active.delete(id)
    })
    const tool: Tool = {...operation, definition: binding.tool.definition, execute: async (args, call) => {
      const id = call.attempt?.id ?? call.id
      const quantities = immutable(estimate(args)), reserve = price(quantities)
      const receipt: ToolReceipt = {kind: 'tool', connection: binding.id, descriptor, tariff, estimate: quantities,
        ...(reserve !== undefined ? {reservation: {usd: reserve}} : {}), ...(funded ? {funding: 'account-quota'} : {}), threshold: this.#budget, cost: null}
      const refused = await this.#admit({...call, id}, receipt, reserve, funded, ceiling)
      if (refused) return refused
      try {
        const result = await execute(args, call)
        if (result.retry?.mode !== 'recover') await settle(id, result)
        return result
      } finally {this.#active.delete(id)}
    }, recover: async (args, call) => {
      const id = call.attempt?.id ?? call.id
      const receipt = (await this.#state.get(namespace, address(id))).value as ToolReceipt | null
      if (!receipt || receipt.kind !== 'tool' || receipt.descriptor !== descriptor) return undefined
      if (receipt.result) return receipt.result
      const result = await recover?.(args, call)
      if (result !== undefined && result.retry?.mode !== 'recover') await settle(id, result)
      return result
    }}
    return {...binding, version, tool}
  }

  #admit(call: Parameters<Tool['execute']>[1], receipt: Json, reserve?: string, funded = false, ceiling = false): Promise<ToolResult | undefined> {
    return this.#serial(async () => {
      call.signal.throwIfAborted()
      if ((await this.#state.get(namespace, address(call.id))).version) {
        this.#log.emit('warn', 'usage.refused', {callId: call.id, reason: 'duplicate-dispatch'})
        return this.#refusal('This call already has a dispatch receipt; it must not be dispatched again')
      }
      const totals = await this.#totals(), exposure = addUSD(this.#estimate(totals.value), reserve ?? '0')
      if (!funded && (!this.#allowed(totals.value) || this.#budget !== null && !atLeastUSD(this.#budget, exposure))) {
        this.#log.emit('warn', 'usage.refused', {callId: call.id, reason: 'exposure', pending: totals.value.outstanding})
        return this.#refusal(`Dispatch stopped before effects: estimated exposure including this reservation USD ${exposure}, threshold USD ${this.#budget}, unknown charges ${this.#unknown(totals.value)}, uncovered ${this.#uncovered(totals.value)}. Inspect original usage receipts and the host budget before admitting new work.`)
      }
      await this.#state.setBatch([
        {namespace, key: 'total', version: totals.version, value: {...totals.value, outstanding: totals.value.outstanding + 1,
          ...(funded ? {account_quota_outstanding: (totals.value.account_quota_outstanding ?? 0) + 1} : {}),
          ...(ceiling ? {covered_outstanding: (totals.value.covered_outstanding ?? 0) + 1} : {}),
          ...(reserve !== undefined ? {reserved_usd: addUSD(totals.value.reserved_usd ?? '0', reserve)} : {})}},
        {namespace, key: address(call.id), version: 0, value: receipt},
      ], call.signal)
      this.#active.set(call.id, {uncertain: false, ...(funded ? {funding: 'account-quota' as const} : {}), ...(ceiling ? {ceiling: true} : {})})
      this.#log.emit('info', 'usage.admitted', {callId: call.id, pending: totals.value.outstanding + 1,
        mode: funded ? 'account-quota' : 'local-estimate'})
      return undefined
    })
  }

  bind(descriptor: ModelDescriptor, operation: Tool, scope?: ResponseScope): Tool {
    descriptor = immutable(descriptor)
    scope = scope === undefined ? undefined : immutable(scope)
    // Capture methods now, like ModelCatalog: later mutation cannot replace an
    // accepted operation behind its descriptor identity.
    const execute = operation.execute.bind(operation), recover = operation.recover?.bind(operation)
    const funded = descriptor.funding === 'account-quota'
    if (descriptor.funding !== undefined && (!funded || descriptor.pricing !== null
      || descriptor.operation === 'generation' && descriptor.interaction === 'session' && descriptor.session.budget)) {
      throw new Error('Account quota funding cannot replace a local tariff or conservative monetary reservation')
    }
    const log = this.#log.scope('model').with({targetId: address(descriptor), operation: descriptor.operation})
    const observe = async (work: (call: Parameters<Tool['execute']>[1]) => Promise<ToolResult | undefined>, call: Parameters<Tool['execute']>[1], recovering: boolean) => {
      const started = log.time(), callId = call.id, port = call.port
      let first = false
      const output = () => {
        if (first) return
        first = true
        log.emit('info', 'model.first-output', {callId, recovering, attempt: call.attempt?.number, durationMs: log.elapsed(started)})
      }
      log.emit('info', 'model.started', {callId, recovering, attempt: call.attempt?.number})
      try {
        const result = await work(port ? {...call, port: {
          emit: async message => {const sequence = await port.emit(message); output(); return sequence},
          emitBatch: async messages => {const sequences = await port.emitBatch(messages); if (messages.length) output(); return sequences},
          receive: () => port.receive(),
        }} : call)
        let usage: ReturnType<typeof tokenUsage>
        try {usage = result && isObject(result.content) ? tokenUsage(result.content.usage) : undefined}
        catch { /* Diagnostic extraction cannot alter the original result or settlement. */ }
        log.emit(result === undefined || result.isError ? 'warn' : 'info', 'model.completed', {
          callId, recovering, attempt: call.attempt?.number, durationMs: log.elapsed(started),
          outcome: result === undefined ? 'unknown' : result.isError ? 'failed' : 'completed',
          inputTokens: usage?.input_tokens ?? undefined, outputTokens: usage?.output_tokens ?? undefined})
        return result
      } catch (error) {
        log.emit('warn', 'model.completed', {...logError(error), callId, recovering, durationMs: log.elapsed(started), outcome: 'unknown'})
        throw error
      }
    }
    return {...operation, execute: async (args, call) => {
      const id = call.attempt?.id ?? call.id
      const reserve = modelSessionReserve(descriptor)
      if (descriptor.operation === 'generation' && descriptor.interaction === 'session' && descriptor.session.budget && reserve === undefined)
        return this.#refusal('This session requires supported original catalog tariffs and capacities for conservative budget admission')
      const refused = await this.#admit({...call, id}, {connection: descriptor.connection, descriptor: address(descriptor),
        pricing: {rates: descriptor.pricing, source: descriptor.source, observed_at: descriptor.observed_at}, threshold: this.#budget, cost: null,
        ...(funded ? {funding: 'account-quota'} : {}),
        ...(scope ? {response: scope} : {}), ...(reserve !== undefined ? {reservation: {usd: reserve, valid: true}} : {})}, reserve, funded)
      if (refused) return refused
      try {
        const result = (await observe(observed => execute(args, observed), call, false))!
        await this.#settle(id, descriptor, result)
        return result
      } finally { this.#active.delete(id); this.#covered.delete(id) }
    }, ...(recover ? {recover: async (args: unknown, call: Parameters<Tool['execute']>[1]) => {
      const id = call.attempt?.id ?? call.id
      const held = await this.#state.get(namespace, address(id))
      if (!held.value || (held.value as Receipt).connection !== descriptor.connection) return undefined
      const result = await observe(observed => recover(args, observed), call, true)
      if (result !== undefined) await this.#settle(id, descriptor, result)
      return result
    }} : {})}
  }

  observe(descriptor: ModelDescriptor, call: string, id: string, result: ToolResult): Promise<boolean> {
    descriptor = immutable(descriptor)
    result = immutable(result)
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
          ? modelSessionReserve({...descriptor, pricing: receipt.pricing.rates}, isObject(result.content) ? result.content.usage : undefined) : undefined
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
        if (cost.usd === null) this.#active.get(call)!.uncertain = true
        if (reservation?.valid) this.#covered.add(call)
        else this.#covered.delete(call)
        if (reservation && !reservation.valid) {this.#active.get(call)!.uncertain = true; return false}
      }
      const totals = await this.#totals()
      return receipt.funding === 'account-quota' || receipt.reservation?.valid !== false && this.#allowed(totals.value)
    })
  }

  async #settle(id: string, descriptor: ModelDescriptor, result: ToolResult): Promise<void> {
    // A failed observation is not the terminal financial result of the original
    // operation. Keep its existing receipt open for the admitted recovery.
    if (result.retry?.mode === 'recover') return
    await this.#serial(async () => {
      const held = await this.#state.get(namespace, address(id)), receipt = held.value as Receipt
      if (!receipt || receipt.connection !== descriptor.connection) throw new Error('Model result has no matching dispatch receipt')
      if (receipt.funding !== descriptor.funding) throw new Error('Model recovery cannot change original dispatch funding')
      if (receipt.cost !== null) return
      // Recovery settles the original dispatch at its retained tariff. A later
      // observation cannot reprice work or create another accounting receipt.
      const continuous = descriptor.operation === 'generation' && descriptor.interaction === 'session' && descriptor.session.metering === 'session'
      const funded = receipt.funding === 'account-quota'
      const cost = funded ? modelCost({...descriptor, pricing: receipt.pricing.rates, funding: 'account-quota'}, undefined)
        : continuous ? {usd: null, reason: 'Observed response charges are retained individually; continuous input outside those reported responses has no complete provider receipt'} as const
        : receipt.pricing ? modelCost({...descriptor, pricing: receipt.pricing.rates}, isObject(result.content) ? result.content.usage : undefined)
        : {usd: null, reason: 'The original dispatch has no retained price observation'} as const
      const totals = await this.#totals()
      const reserved = receipt.reservation
      const covered = reserved?.valid === true && !result.isError
      const failedReserve = cost.usd === null && !reserved && receipt.descriptor === address(descriptor) && retryableModelResult(result).retry
        ? finiteReserve({...descriptor, pricing: receipt.pricing.rates}) : undefined
      await this.#state.setBatch([
        {namespace, key: 'total', version: totals.version, value: {...totals.value,
          usd: addUSD(totals.value.usd, cost.usd ?? '0'), completed: totals.value.completed + 1,
          ...(funded ? {account_quota_completed: (totals.value.account_quota_completed ?? 0) + 1,
            account_quota_outstanding: (totals.value.account_quota_outstanding ?? 0) - 1} : {}),
          ...(reserved ? {reserved_usd: subtractUSD(totals.value.reserved_usd ?? '0', reserved.usd),
            provisional_usd: addUSD(totals.value.provisional_usd ?? '0', reserved.usd),
            covered: (totals.value.covered ?? 0) + (covered ? 1 : 0)} : {}),
          ...(failedReserve !== undefined ? {provisional_usd: addUSD(totals.value.provisional_usd ?? '0', failedReserve.usd),
            covered: (totals.value.covered ?? 0) + 1} : {}),
          unpriced: totals.value.unpriced + (cost.usd === null ? 1 : 0), outstanding: totals.value.outstanding - 1}},
        {namespace, key: address(id), version: held.version, value: {...receipt, cost,
          ...(reserved ? {provisional_usd: reserved.usd, covered,
            provision_reason: 'Conservative catalog capacity estimate for unreported final input or response; actual charge remains unknown'} : {}),
          ...(failedReserve !== undefined ? {provisional_usd: failedReserve.usd, covered: true, evidence: result.content,
            capacity: failedReserve.capacity,
            provision_reason: 'Original finite inference capacity at the maximum supported original tariff; actual failed-attempt charge remains unknown'} : {}),
          ...('response' in receipt ? {evidence: result.content} : {})}},
      ])
      this.#active.delete(id)
      this.#covered.delete(id)
      this.#log.emit(cost.usd === null ? 'warn' : 'info', 'usage.settled', {callId: id, outcome: cost.usd === null ? 'unknown' : 'completed',
        mode: funded ? 'account-quota' : 'local-estimate'})
    })
  }

  #unknown(totals: Totals): number {
    return totals.unpriced + totals.outstanding - [...this.#active.values()].filter(item => !item.uncertain).length
  }
  #accountUnknown(totals: Totals): number {
    return (totals.account_quota_completed ?? 0) + (totals.account_quota_outstanding ?? 0)
      - [...this.#active.values()].filter(item => item.funding === 'account-quota' && !item.uncertain).length
  }
  #uncovered(totals: Totals): number {
    return this.#unknown(totals) - this.#accountUnknown(totals) - (totals.covered ?? 0)
      - (totals.covered_outstanding ?? 0) + [...this.#active.values()].filter(item => item.ceiling && !item.uncertain).length
      - [...this.#covered].filter(id => this.#active.get(id)?.uncertain === true).length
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

// Receipts still awaiting their cost, keyed by the address of the original call's
// ID. The totals count them; these name them, so an owner can find each call.
export async function outstandingReceipts(state: State): Promise<readonly Readonly<{key: string; version: number; connection: string}>[]> {
  const receipts: {key: string; version: number; connection: string}[] = []
  for (let after = '';;) {
    const keys = state.keys(namespace, '', after, 64)
    for (const key of keys) {
      const held = await state.get(namespace, key), receipt = held.value as Receipt | ToolReceipt | Totals | null
      if (receipt && 'cost' in receipt && receipt.cost === null) receipts.push({key, version: held.version, connection: receipt.connection})
    }
    if (keys.length < 64) return receipts
    after = keys.at(-1)!
  }
}
