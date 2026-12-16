import {join} from 'node:path'
import type {ModelFunding} from '../adapters/models/funding.ts'
import {ExtensionScope} from '../host/extension-scope.ts'
import {facilityState} from '../host/facility-state.ts'
import {HostStorage} from '../host/host-storage.ts'
import {packageLimits} from '../host/package-limits.ts'
import {atLeastUSD} from '../utils/money.ts'
import {writeJson} from './evidence.ts'
import {ModelAllowance} from './model-allowance.ts'
import {Observation} from './observation.ts'
import type {TrialContext} from './scenario.ts'

// All sessions and threads of one subject share its durable allowance. Only
// this trial's observers see in-flight calls; recovery treats them as unknown.
export async function openModelAllowance(directory: string, budget: string | undefined, signal: AbortSignal, dispose: (close: () => Promise<void>) => void,
  log?: TrialContext['log'], attempts?: number) {
  const storage = new HostStorage('evaluation', join(directory, 'model-usage.sqlite'), packageLimits.valueBytes, log)
  const scope = new ExtensionScope([storage], log)
  dispose(() => scope.close())
  await scope.open(signal)
  return ModelAllowance.open(facilityState(scope.get(storage), 'model-usage'), budget, attempts)
}

export async function trialModelUsage(context: TrialContext, budget: string, attempts?: number, subject?: ModelAllowance) {
  const assigned = context.executionProfile?.budgetUSD
  if (assigned !== undefined && atLeastUSD(budget, assigned)) budget = assigned
  const allowance = subject ?? await openModelAllowance(context.directory, budget, context.signal,
    close => context.defer('model allowance storage', close), context.log, attempts)
  let pending = 0
  let closed = false
  const observe = async () => {
    const observation = await allowance.observe(pending)
    await writeJson(join(context.directory, 'usage.json'), {at: new Date().toISOString(), ...observation})
  }
  const observation = new Observation(observe, () => context.log.emit('warn', 'evaluation.usage-unavailable', {outcome: 'failed'}))
  context.defer('final model usage', async () => {
    closed = true
    await observation.close()
    if (pending) throw new Error('Provider dispatch is still active during final accounting')
    await allowance.close()
    await observe()
  })
  await observation.start()
  const funding = (model: Readonly<Record<string, unknown>>): ModelFunding => async (ctx, maxOutputTokens) => {
    if (closed) return null
    pending++
    try {
      const reservation = await allowance.funding(model, () => {pending--})(ctx, maxOutputTokens)
      if (reservation) return reservation
    } catch (error) {pending--; throw error}
    pending--
    context.log.emit('warn', 'evaluation.model.refused', {rootId: ctx.sessionId, callId: ctx.id, outcome: 'failed'})
    return null
  }
  const report = async () => ({budget, exposure: (await allowance.observe()).usage.budget_estimate_usd, calls: await allowance.receipts()})
  return {funding, report}
}
