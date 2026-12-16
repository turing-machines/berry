import {capture} from '../../runtime/memory/value.ts'
import {isObject} from '../../utils/object.ts'

// Funding and tariff tiers belong to the supplier record selected for the operation.
export type ModelPricing = Readonly<{
  pricing: readonly Readonly<{quantity: string; unit: string; currency: string; amount: string; min_prompt_tokens?: number}>[] | null
  funding?: 'account-quota'
}>

export function modelPricing(row?: Readonly<Record<string, unknown>>): ModelPricing {
  const {pricing = null, funding} = row ?? {}
  if (pricing !== null && (!Array.isArray(pricing) || pricing.some(rate =>
    !isObject(rate) || typeof rate.amount !== 'string' || !/^\d+(\.\d+)?$/.test(rate.amount)
    || ![rate.quantity, rate.unit, rate.currency].every(value => typeof value === 'string' && value.length > 0)
    || rate.min_prompt_tokens !== undefined && (!Number.isSafeInteger(rate.min_prompt_tokens) || Number(rate.min_prompt_tokens) < 1)
    || Object.keys(rate).some(key => !['quantity', 'unit', 'currency', 'amount', 'min_prompt_tokens'].includes(key))))) throw new Error('Invalid model pricing')
  const rates = pricing as ModelPricing['pricing']
  if (rates && new Set(rates.map(rate => JSON.stringify([rate.quantity, rate.unit, rate.currency, rate.min_prompt_tokens ?? 0]))).size !== rates.length)
    throw new Error('Duplicate model pricing tier')
  if (funding !== undefined && (funding !== 'account-quota' || rates !== null))
    throw new Error('Account quota funding requires distinct external accounting without a local monetary tariff')
  return capture({pricing: rates, ...(funding === undefined ? {} : {funding})}, 1_048_576) as ModelPricing
}
