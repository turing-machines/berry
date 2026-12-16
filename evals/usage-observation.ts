import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {atLeastUSD} from '../utils/money.ts'

export type UsageObservation = {at: string; finalized: boolean; usage: {usd: string; budget_estimate_usd: string; completed: number; unknown: number; uncovered: number; pending: number; outstanding: number; unpriced: number; stopped: boolean}}

// A live trial can have missing receipts even when the recorded subtotal is zero.
export function unresolvedCharges(item: {usage?: UsageObservation; modelMode: string}): boolean {
  if (!item.usage) return item.modelMode === 'live'
  const {finalized, usage} = item.usage
  return !finalized || usage.pending !== 0 || usage.unknown !== 0 || usage.outstanding !== 0 || usage.unpriced !== 0 || usage.uncovered !== 0
}

export async function readUsage(directory: string): Promise<UsageObservation | undefined> {
  const value = await readFile(join(directory, 'usage.json'), 'utf8').then(JSON.parse)
    .catch(error => {if (error.code !== 'ENOENT') throw error})
  if (value === undefined) return undefined
  if (!value || typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at)) || typeof value.finalized !== 'boolean' || typeof value.usage?.usd !== 'string'
    || typeof value.usage.budget_estimate_usd !== 'string' || typeof value.usage.stopped !== 'boolean'
    || ['completed', 'unknown', 'uncovered', 'pending', 'outstanding', 'unpriced'].some(key => !Number.isSafeInteger(value.usage[key]) || value.usage[key] < 0)
    || !atLeastUSD(value.usage.budget_estimate_usd, value.usage.usd)) throw new Error('Invalid retained Usage observation')
  return value
}
