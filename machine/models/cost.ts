import {isObject} from '../../utils/object.ts'
import type {ModelDescriptor} from './descriptor.ts'

// Decimal USD arithmetic preserves the catalog's precision, including prices
// smaller than a cent. Division by a million only changes the decimal scale.
function decimal(value: string): {units: bigint; scale: number} {
  if (!/^\d+(\.\d+)?$/.test(value) || value.length > 128) throw new Error('Expected a nonnegative decimal amount of at most 128 characters')
  const [whole, fraction = ''] = value.split('.')
  return {units: BigInt(whole! + fraction), scale: fraction.length}
}
function format(units: bigint, scale: number): string {
  const text = units.toString().padStart(scale + 1, '0')
  return scale ? (text.slice(0, -scale) + '.' + text.slice(-scale)).replace(/\.?0+$/, '') : text
}
export function addUSD(left: string, right: string): string {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  return format(a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale), scale)
}
export function atLeastUSD(left: string, right: string): boolean {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  return a.units * 10n ** BigInt(scale - a.scale) >= b.units * 10n ** BigInt(scale - b.scale)
}

export type Cost = Readonly<{usd: string; basis: 'catalog_estimate'; quantities: Readonly<Record<string, number>>}> | Readonly<{usd: null; reason: string}>

// The same two reported token shapes as tokenUsage. No tokenizer, inferred
// missing input/output count, or provider invoice is substituted for evidence.
export function modelCost(descriptor: ModelDescriptor, usage: unknown): Cost {
  const unknown = (reason: string): Cost => ({usd: null, reason})
  if (!isObject(usage)) return unknown('The operation reported no usage')
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  const details = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {}
  const chat = 'prompt_tokens' in usage
  const input = chat ? usage.prompt_tokens : usage.input_tokens
  const output = chat ? usage.completion_tokens : usage.output_tokens
  const read = chat ? details.cached_tokens ?? 0 : usage.cache_read_input_tokens ?? 0
  const write = chat ? details.cache_write_tokens ?? 0 : usage.cache_creation_input_tokens ?? 0
  if (![input, output, read, write].every(count)) return unknown('Missing or invalid token counters')
  const prompt = chat ? Number(input) : Number(input) + Number(read) + Number(write)
  const uncached = chat ? Number(input) - Number(read) - Number(write) : Number(input)
  if (uncached < 0 || !Number.isSafeInteger(prompt)) return unknown('Inconsistent token counters')
  const quantities: Record<string, number> = {input_tokens: uncached, output_tokens: Number(output),
    input_cache_read: Number(read), input_cache_write: Number(write)}
  // Audio may have a separate price. Absence of a modality counter is not zero.
  if (descriptor.pricing?.some(rate => rate.quantity === 'input_audio_tokens')) {
    if (!count(details.audio_tokens) || details.audio_tokens > uncached) return unknown('Audio pricing requires a separate reported input counter')
    quantities.input_audio_tokens = details.audio_tokens
    quantities.input_tokens = uncached - details.audio_tokens
  }
  if (!descriptor.pricing?.length) return unknown('No catalog pricing is declared')
  if (descriptor.pricing.some(rate => !(rate.quantity in quantities) || rate.unit !== 'million_tokens' || rate.currency !== 'USD'))
    return unknown('Catalog pricing contains an unsupported quantity, unit or currency')
  let usd = '0'
  for (const [quantity, tokens] of Object.entries(quantities)) {
    if (!tokens) continue
    const rates = descriptor.pricing.filter(rate => rate.quantity === quantity && (rate.min_prompt_tokens ?? 0) <= prompt)
      .sort((a, b) => (b.min_prompt_tokens ?? 0) - (a.min_prompt_tokens ?? 0))
    const rate = rates[0]
    if (!rate) return unknown(`No applicable catalog price for ${quantity}`)
    if (rate.amount.length > 128) return unknown('Catalog amount exceeds the supported decimal precision')
    const amount = decimal(rate.amount)
    usd = addUSD(usd, format(amount.units * BigInt(tokens), amount.scale + 6))
  }
  return {usd, basis: 'catalog_estimate', quantities}
}
