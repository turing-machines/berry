import {isObject} from '../../utils/object.ts'
import type {ModelPricing} from './pricing.ts'
import {addUSD, atLeastUSD, reportedUSD} from '../../utils/money.ts'
import {decimal, format} from '../../utils/decimal.ts'

type InferenceCapacity = Readonly<{input: number; output?: number}>
type CatalogBounds = Readonly<Record<string, unknown>>

function tokenLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function tokenCost(rate: string, tokens: number): string {
  const amount = decimal(rate)
  return format(amount.units * BigInt(tokens), amount.scale + 6)
}

function maximumRate(rates: NonNullable<ModelPricing['pricing']>, prefix: 'input_' | 'output_'): string {
  return rates.filter(rate => rate.quantity.startsWith(prefix)).reduce((amount, rate) =>
    atLeastUSD(rate.amount, amount) ? rate.amount : amount, '0')
}

function embeddingRates(pricing: ModelPricing['pricing']) {
  return pricing?.length && pricing.every(rate => rate.quantity === 'input_tokens' && rate.unit === 'million_tokens' && rate.currency === 'USD')
    ? pricing : undefined
}

function conservativeSession(model: CatalogBounds, tariff: ModelPricing): boolean {
  const policy = isObject(model.metadata) ? model.metadata.budget : undefined
  if (policy !== undefined && (policy !== 'conservative' || tariff.funding !== undefined))
    throw new Error('Invalid model budget policy or funding')
  return model.operation === 'generation' && model.interaction === 'session' && policy === 'conservative'
}

// Admission estimate only: this is never substituted for reported quantities
// or an invoice. Admission and settlement use the captured supplier tariff.
export function modelSessionReserve(model: CatalogBounds, tariff: ModelPricing, usage?: unknown): string | undefined {
  if (!conservativeSession(model, tariff)) return undefined
  const rates = tariff.pricing
  if (!rates?.length || rates.some(rate => rate.currency !== 'USD' || rate.unit !== 'million_tokens'
    || !['input_tokens', 'input_audio_tokens', 'output_tokens', 'output_audio_tokens'].includes(rate.quantity))) return undefined
  if (!['input_tokens', 'input_audio_tokens', 'output_tokens', 'output_audio_tokens'].every(quantity =>
    rates.some(rate => rate.quantity === quantity && (rate.min_prompt_tokens ?? 0) === 0))) return undefined
  if (!tokenLimit(model.context_length) || !tokenLimit(model.max_output_tokens)) return undefined
  let input = model.context_length, output = model.max_output_tokens
  if (usage !== undefined && usage !== null) {
    if (!isObject(usage) || !Number.isSafeInteger(usage.prompt_tokens) || !Number.isSafeInteger(usage.completion_tokens)
      || Number(usage.prompt_tokens) < 0 || Number(usage.prompt_tokens) > input
      || Number(usage.completion_tokens) < 0 || Number(usage.completion_tokens) > output) return undefined
    input = Number(usage.prompt_tokens)
    output = Number(usage.completion_tokens)
  }
  return addUSD(tokenCost(maximumRate(rates, 'input_'), input), tokenCost(maximumRate(rates, 'output_'), output))
}

// A finite inference has one bounded input window. For
// an unreported attempt, retain the most expensive supported token rate
// across cache/modality/prompt tiers. This is exposure, never reported usage.
export function finiteReserve(model: CatalogBounds, {pricing, funding}: ModelPricing, request?: InferenceCapacity): Readonly<{usd: string; capacity: InferenceCapacity}> | undefined {
  if (funding === 'account-quota' || model.interaction === 'session') return undefined
  if (model.operation === 'music-generation') {
    const rate = songRate(pricing)
    return rate && {usd: rate.amount, capacity: {input: 0}}
  }
  if (model.operation === 'embedding') {
    const rates = embeddingRates(pricing), input = model.max_input_tokens
    // A per-text context window does not bound the charge for a whole batch.
    if (!tokenLimit(input) || !rates?.some(rate => rate.min_prompt_tokens === undefined)) return undefined
    if (request && (request.input !== input || request.output !== undefined)) throw new Error('Invalid finite inference capacity')
    return {usd: tokenCost(maximumRate(rates, 'input_'), input), capacity: {input}}
  }
  const tokens = ['generation', 'image-generation', 'video-generation'].some(operation => operation === model.operation)
  if (!tokens && model.operation !== 'classification') return undefined
  const rates = pricing
  if (!rates?.length || rates.some(rate => rate.currency !== 'USD' || rate.unit !== 'million_tokens'
    || !['input_tokens', 'input_cache_read', 'input_cache_write', 'input_audio_tokens', 'output_tokens', 'output_audio_tokens', 'output_image_tokens', 'output_video_tokens'].includes(rate.quantity))) return undefined
  if (!['input_tokens', 'output_tokens'].every(quantity => rates.some(rate => rate.quantity === quantity && (rate.min_prompt_tokens ?? 0) === 0))) return undefined
  // Classification declares a whole-request input bound, but no output bound.
  // Only an explicitly free output tariff can therefore bound its exposure.
  const outputRate = maximumRate(rates, 'output_')
  if (model.operation === 'classification' && decimal(outputRate).units !== 0n) return undefined
  const input = model.operation === 'classification' ? model.max_input_tokens ?? model.context_length : model.context_length
  const output = tokens ? model.max_output_tokens : undefined
  if (!tokenLimit(input) || tokens && !tokenLimit(output)) return undefined
  const capacity = request ?? {input, ...(tokenLimit(output) && {output})}
  if (!tokenLimit(capacity.input) || capacity.input > input
    || (tokenLimit(output) ? !tokenLimit(capacity.output) || capacity.output > output : capacity.output !== undefined))
    throw new Error('Invalid finite inference capacity')
  return {usd: addUSD(tokenCost(maximumRate(rates, 'input_'), capacity.input), tokenCost(outputRate, capacity.output ?? 0)), capacity: Object.freeze({...capacity})}
}

function songRate(pricing: ModelPricing['pricing']) {
  const rate = pricing?.[0]
  return pricing?.length === 1 && rate?.currency === 'USD' && rate.unit === 'song' && rate.quantity === 'songs' && rate.min_prompt_tokens === undefined ? rate : undefined
}

export type Cost = Readonly<{usd: string; basis: 'catalog_estimate' | 'provider_reported'; quantities: Readonly<Record<string, number>>}>
  | Readonly<{usd: '0'; basis: 'not_charged'}>
  | Readonly<{usd: null; reason: string; basis?: 'account-quota'}>

// Use only supported reported counters. No inferred duration, tokenizer,
// missing input/output count, or provider invoice substitutes for evidence.
export function modelCost(operation: string, {pricing, funding}: ModelPricing, usage: unknown): Cost {
  if (funding === 'account-quota') return {usd: null, basis: 'account-quota',
    reason: 'The supplying account authority admits quota and retains the actual customer charge and supplier cost; neither is inferred by this runtime'}
  const unknown = (reason: string): Cost => ({usd: null, reason})
  if (!isObject(usage)) return unknown('The operation reported no usage')
  if (operation === 'music-generation') {
    const rate = songRate(pricing)
    return rate && usage.songs === 1 ? {usd: rate.amount, basis: 'catalog_estimate', quantities: {songs: 1}} : unknown('Missing confirmed song and tariff')
  }
  if ((operation === 'image-generation' || operation === 'video-generation') && !pricing?.some(rate => rate.unit === 'million_tokens')) {
    const cost = usage.cost
    const usd = reportedUSD(cost)
    if (usd === null || typeof cost !== 'number')
      return unknown('Missing or invalid provider-reported media cost')
    const rates = pricing
    if (!rates || rates.length !== 1 || rates[0]!.quantity !== 'reported_usd' || rates[0]!.unit !== 'USD'
      || rates[0]!.currency !== 'USD' || rates[0]!.amount !== '1' || rates[0]!.min_prompt_tokens !== undefined)
      return unknown('This media profile does not declare provider-reported USD accounting')
    return {usd, basis: 'provider_reported', quantities: {reported_usd: cost}}
  }
  // Per-second tariffs meter a recognizer by its reported duration; an audio
  // chat model priced per token is metered by its token counters below.
  if (operation === 'transcription' && !pricing?.some(rate => rate.unit === 'million_tokens')) {
    const seconds = usage.audioSeconds
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > Number.MAX_SAFE_INTEGER)
      return unknown('Missing or invalid reported audioSeconds counter')
    if (!pricing?.length) return unknown('No catalog pricing is declared for the reported audio usage')
    const rate = pricing[0]!
    if (pricing.length !== 1 || rate.quantity !== 'audio_seconds' || rate.unit !== 'second' || rate.currency !== 'USD'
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
  if (operation === 'embedding') {
    const input = usage.prompt_tokens ?? usage.input_tokens
    if (!count(input) || usage.prompt_tokens !== undefined && usage.input_tokens !== undefined && usage.prompt_tokens !== usage.input_tokens
      || usage.total_tokens !== undefined && usage.total_tokens !== input
      || [usage.completion_tokens, usage.output_tokens].some(value => value !== undefined && value !== 0))
      return unknown('Missing or inconsistent reported embedding input counters')
    const rates = embeddingRates(pricing)
    if (!rates) return unknown('Embedding pricing requires declared USD input-token rates')
    const rate = [...rates].filter(rate => (rate.min_prompt_tokens ?? 0) <= input)
      .sort((a, b) => (b.min_prompt_tokens ?? 0) - (a.min_prompt_tokens ?? 0))[0]
    if (!rate || rate.amount.length > 128) return unknown('No supported input tariff applies to this embedding response')
    return {usd: tokenCost(rate.amount, input), basis: 'catalog_estimate', quantities: {input_tokens: input}}
  }
  if ((usage.tool_use_prompt_tokens ?? 0) !== 0)
    return unknown('Separate tool-use counters have no confirmed tariff')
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
  if (pricing?.some(rate => rate.quantity === 'input_audio_tokens')) {
    if (!count(details.audio_tokens) || details.audio_tokens > uncached) return unknown('Audio pricing requires a separate reported input counter')
    quantities.input_audio_tokens = details.audio_tokens
    quantities.input_tokens = uncached - details.audio_tokens
  }
  for (const modality of ['audio_tokens', 'image_tokens', 'video_tokens']) {
    const quantity = 'output_' + modality
    if (!pricing?.some(rate => rate.quantity === quantity)) continue
    const n = completed[modality]
    if (!count(n) || n > quantities.output_tokens!) return unknown('Modality pricing requires a separate reported output counter')
    quantities[quantity] = n
    quantities.output_tokens = quantities.output_tokens! - n
  }
  if (!pricing?.length) return unknown('No catalog pricing is declared')
  if (pricing.some(rate => !(rate.quantity in quantities) || rate.unit !== 'million_tokens' || rate.currency !== 'USD'))
    return unknown('Catalog pricing contains an unsupported quantity, unit or currency')
  let usd = '0'
  for (const [quantity, tokens] of Object.entries(quantities)) {
    if (!tokens) continue
    const rates = pricing.filter(rate => rate.quantity === quantity && (rate.min_prompt_tokens ?? 0) <= prompt)
      .sort((a, b) => (b.min_prompt_tokens ?? 0) - (a.min_prompt_tokens ?? 0))
    const rate = rates[0]
    if (!rate) return unknown(`No applicable catalog price for ${quantity}`)
    if (rate.amount.length > 128) return unknown('Catalog amount exceeds the supported decimal precision')
    usd = addUSD(usd, tokenCost(rate.amount, tokens))
  }
  return {usd, basis: 'catalog_estimate', quantities}
}
