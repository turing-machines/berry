import {isObject} from '../../utils/object.ts'
import type {ModelDescriptor} from './descriptor.ts'

// Decimal USD arithmetic preserves the catalog's precision, including prices
// smaller than a cent. Quantity scaling never multiplies floating-point USD.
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
export function subtractUSD(left: string, right: string): string {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  const units = a.units * 10n ** BigInt(scale - a.scale) - b.units * 10n ** BigInt(scale - b.scale)
  if (units < 0n) throw new Error('A monetary reservation cannot become negative')
  return format(units, scale)
}

// Admission estimate only: this is never substituted for reported quantities
// or an invoice. The original descriptor supplies both capacity and tariffs.
export function sessionReserve(descriptor: ModelDescriptor, usage?: unknown): string | undefined {
  if (descriptor.funding === 'account-quota') return undefined
  if (descriptor.operation !== 'generation' || descriptor.interaction !== 'session' || descriptor.session.budget !== 'conservative') return undefined
  const rates = descriptor.pricing
  if (!rates?.length || rates.some(rate => rate.currency !== 'USD' || rate.unit !== 'million_tokens'
    || !['input_tokens', 'input_audio_tokens', 'output_tokens', 'output_audio_tokens'].includes(rate.quantity))) return undefined
  if (!['input_tokens', 'input_audio_tokens', 'output_tokens', 'output_audio_tokens'].every(quantity =>
    rates.some(rate => rate.quantity === quantity && (rate.min_prompt_tokens ?? 0) === 0))) return undefined
  const maximum = (prefix: string) => rates.filter(rate => rate.quantity.startsWith(prefix)).reduce<string | undefined>((value, rate) =>
    value === undefined || atLeastUSD(rate.amount, value) ? rate.amount : value, undefined)
  const inputRate = maximum('input_'), outputRate = maximum('output_')
  if (inputRate === undefined || outputRate === undefined) return undefined
  let input = descriptor.context_length, output = descriptor.max_output_tokens
  if (usage !== undefined && usage !== null) {
    if (!isObject(usage) || !Number.isSafeInteger(usage.prompt_tokens) || !Number.isSafeInteger(usage.completion_tokens)
      || Number(usage.prompt_tokens) < 0 || Number(usage.prompt_tokens) > input
      || Number(usage.completion_tokens) < 0 || Number(usage.completion_tokens) > output) return undefined
    input = Number(usage.prompt_tokens); output = Number(usage.completion_tokens)
  }
  const price = (rate: string, tokens: number) => {const value = decimal(rate); return format(value.units * BigInt(tokens), value.scale + 6)}
  return addUSD(price(inputRate, input), price(outputRate, output))
}

export type Cost = Readonly<{usd: string; basis: 'catalog_estimate'; quantities: Readonly<Record<string, number>>}>
  | Readonly<{usd: null; reason: string; basis?: 'account-quota'}>

// Use only supported reported counters. No inferred duration, tokenizer,
// missing input/output count, or provider invoice substitutes for evidence.
export function modelCost(descriptor: ModelDescriptor, usage: unknown): Cost {
  if (descriptor.funding === 'account-quota') return {usd: null, basis: 'account-quota',
    reason: 'The supplying account authority admits quota and retains the actual customer charge and supplier cost; neither is inferred by this machine'}
  const unknown = (reason: string): Cost => ({usd: null, reason})
  if (!isObject(usage)) return unknown('The operation reported no usage')
  if (descriptor.operation === 'transcription') {
    const seconds = usage.audioSeconds
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > Number.MAX_SAFE_INTEGER)
      return unknown('Missing or invalid reported audioSeconds counter')
    if (!descriptor.pricing?.length) return unknown('No catalog pricing is declared for the reported audio usage')
    const rate = descriptor.pricing[0]!
    if (descriptor.pricing.length !== 1 || rate.quantity !== 'audio_seconds' || rate.unit !== 'second' || rate.currency !== 'USD'
      || rate.min_prompt_tokens !== undefined) return unknown('Audio pricing requires one unconditional USD rate per audio second')
    if (!/^\d+(\.\d+)?$/.test(rate.amount) || rate.amount.length > 128) return unknown('Catalog amount exceeds the supported decimal precision')
    // Price the reported JSON number's decimal representation, including small
    // scientific notation. Do not round or derive duration from input samples.
    const [significand, exponent = '0'] = String(seconds).split('e'), quantity = decimal(significand!), amount = decimal(rate.amount)
    const usd = format(amount.units * quantity.units, amount.scale + quantity.scale - Number(exponent))
    if (usd.length > 128) return unknown('Calculated audio cost exceeds the supported decimal precision')
    return {usd, basis: 'catalog_estimate', quantities: {audio_seconds: seconds}}
  }
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  if (descriptor.operation === 'embedding') {
    const input = usage.prompt_tokens ?? usage.input_tokens
    if (!count(input) || usage.prompt_tokens !== undefined && usage.input_tokens !== undefined && usage.prompt_tokens !== usage.input_tokens
      || usage.total_tokens !== undefined && usage.total_tokens !== input
      || [usage.completion_tokens, usage.output_tokens].some(value => value !== undefined && value !== 0))
      return unknown('Missing or inconsistent reported embedding input counters')
    const rates = descriptor.pricing
    if (!rates?.length || rates.some(rate => rate.quantity !== 'input_tokens' || rate.unit !== 'million_tokens' || rate.currency !== 'USD'))
      return unknown('Embedding pricing requires declared USD input-token rates')
    const rate = [...rates].filter(rate => (rate.min_prompt_tokens ?? 0) <= input)
      .sort((a, b) => (b.min_prompt_tokens ?? 0) - (a.min_prompt_tokens ?? 0))[0]
    if (!rate || rate.amount.length > 128) return unknown('No supported input tariff applies to this embedding response')
    const amount = decimal(rate.amount)
    return {usd: format(amount.units * BigInt(input), amount.scale + 6), basis: 'catalog_estimate', quantities: {input_tokens: input}}
  }
  const details = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {}
  const completed = isObject(usage.completion_tokens_details) ? usage.completion_tokens_details : {}
  if ((details.unclassified_tokens ?? 0) !== 0 || (completed.unclassified_tokens ?? 0) !== 0)
    return unknown('Reported totals include tokens without a confirmed modality; their actual tariff is unknown')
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
  if (descriptor.pricing?.some(rate => rate.quantity === 'output_audio_tokens')) {
    if (!count(completed.audio_tokens) || completed.audio_tokens > Number(output)) return unknown('Audio pricing requires a separate reported output counter')
    quantities.output_audio_tokens = completed.audio_tokens
    quantities.output_tokens = Number(output) - completed.audio_tokens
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
