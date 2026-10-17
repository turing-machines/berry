import {isObject} from '../../utils/object.ts'
import type {ModelDescriptor} from './descriptor.ts'
import {decimal, format, addUSD, atLeastUSD} from '../money.ts'
export {addUSD, subtractUSD, atLeastUSD} from '../money.ts'

// Admission estimate only: this is never substituted for reported quantities
// or an invoice. The original descriptor supplies both capacity and tariffs.
export function modelSessionReserve(descriptor: ModelDescriptor, usage?: unknown): string | undefined {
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

// A finite inference has one bounded input window. For
// an unreported failed attempt, retain the most expensive supported token rate
// across cache/modality/prompt tiers. This is exposure, never reported usage.
export function finiteReserve(descriptor: ModelDescriptor): Readonly<{usd: string; capacity: {input: number; output?: number}}> | undefined {
  if (descriptor.funding === 'account-quota' || descriptor.operation !== 'generation' && descriptor.operation !== 'classification'
    || descriptor.interaction === 'session') return undefined
  const rates = descriptor.pricing
  if (!rates?.length || rates.some(rate => rate.currency !== 'USD' || rate.unit !== 'million_tokens'
    || !['input_tokens', 'input_cache_read', 'input_cache_write', 'input_audio_tokens', 'output_tokens', 'output_audio_tokens'].includes(rate.quantity))) return undefined
  if (!['input_tokens', 'output_tokens'].every(quantity => rates.some(rate => rate.quantity === quantity && (rate.min_prompt_tokens ?? 0) === 0))) return undefined
  const maximum = (prefix: string) => rates.filter(rate => rate.quantity.startsWith(prefix)).reduce((amount, rate) =>
    atLeastUSD(rate.amount, amount) ? rate.amount : amount, '0')
  const price = (rate: string, tokens: number) => {const value = decimal(rate); return format(value.units * BigInt(tokens), value.scale + 6)}
  // Classification declares a whole-request input bound, but no output bound.
  // Only an explicitly free output tariff can therefore bound its exposure.
  const outputRate = maximum('output_')
  if (descriptor.operation === 'classification' && decimal(outputRate).units !== 0n) return undefined
  const capacity = descriptor.operation === 'classification'
    ? {input: descriptor.max_input_tokens ?? descriptor.context_length}
    : {input: descriptor.context_length, output: descriptor.max_output_tokens}
  return {usd: addUSD(price(maximum('input_'), capacity.input), price(outputRate, capacity.output ?? 0)), capacity}
}

export type Cost = Readonly<{usd: string; basis: 'catalog_estimate' | 'provider_reported'; quantities: Readonly<Record<string, number>>}>
  | Readonly<{usd: null; reason: string; basis?: 'account-quota'}>

// Use only supported reported counters. No inferred duration, tokenizer,
// missing input/output count, or provider invoice substitutes for evidence.
export function modelCost(descriptor: ModelDescriptor, usage: unknown): Cost {
  if (descriptor.funding === 'account-quota') return {usd: null, basis: 'account-quota',
    reason: 'The supplying account authority admits quota and retains the actual customer charge and supplier cost; neither is inferred by this machine'}
  const unknown = (reason: string): Cost => ({usd: null, reason})
  if (!isObject(usage)) return unknown('The operation reported no usage')
  if (descriptor.operation === 'image-generation' || descriptor.operation === 'video-generation') {
    const cost = usage.cost
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0 || cost > Number.MAX_SAFE_INTEGER)
      return unknown('Missing or invalid provider-reported media cost')
    const rates = descriptor.pricing
    if (!rates || rates.length !== 1 || rates[0]!.quantity !== 'reported_usd' || rates[0]!.unit !== 'USD'
      || rates[0]!.currency !== 'USD' || rates[0]!.amount !== '1' || rates[0]!.min_prompt_tokens !== undefined)
      return unknown('This media profile does not declare provider-reported USD accounting')
    const [significand, exponent = '0'] = String(cost).split('e'), value = decimal(significand!)
    const usd = format(value.units, value.scale - Number(exponent))
    if (usd.length > 128) return unknown('Reported media cost exceeds the supported decimal precision')
    return {usd, basis: 'provider_reported', quantities: {reported_usd: cost}}
  }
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
