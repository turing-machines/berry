import {Contract, type Schema} from '../linking/contract.ts'
import type {Value} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'

export const contextTokensSchema = {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER} as const

export function inputCapacity(contextTokens: number | undefined, outputTokens: number): Readonly<{inputCapacity?: number}> {
  return contextTokens === undefined ? {} : {inputCapacity: Math.max(0, contextTokens - outputTokens)}
}

export type TokenUsage = Readonly<{
  inputTokens: number
  totalTokens: number
  cachedTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}>
export const tokenUsageSchema: Schema = {anyOf: [{type: 'null'}, {type: 'object', additionalProperties: false,
  required: ['inputTokens', 'totalTokens'], properties: {
    inputTokens: {type: 'integer', minimum: 0}, totalTokens: {type: 'integer', minimum: 0},
    cachedTokens: {type: 'integer', minimum: 0},
    cacheWriteTokens: {type: 'integer', minimum: 0},
    reasoningTokens: {type: 'integer', minimum: 0},
  }}]}
const contract = new Contract({input: tokenUsageSchema}, 8192)

function boundedCount(value: unknown, maximum: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : undefined
}

export function readTokenUsage(value: unknown): TokenUsage | null {
  if (!isObject(value)) return null
  const {inputTokens, totalTokens, cachedTokens, cacheWriteTokens, reasoningTokens} = value
  if (typeof inputTokens !== 'number' || typeof totalTokens !== 'number'
    || !Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(totalTokens)
    || inputTokens < 0 || totalTokens < inputTokens) return null
  const cached = boundedCount(cachedTokens, inputTokens)
  const cacheWrite = boundedCount(cacheWriteTokens, inputTokens)
  const reasoning = boundedCount(reasoningTokens, totalTokens - inputTokens)
  return {
    inputTokens,
    totalTokens,
    ...(cached !== undefined && {cachedTokens: cached}),
    ...(cacheWrite !== undefined && {cacheWriteTokens: cacheWrite}),
    ...(reasoning !== undefined && {reasoningTokens: reasoning}),
  }
}

// Missing measurement stays unknown. These are observed token counts, neither
// an execution allowance nor a price; the provider never mints a new budget.
export function tokenUsage(value: Value): TokenUsage | null {
  contract.input(value)
  const usage = value as TokenUsage | null
  if (usage && (!readTokenUsage(usage)
    || usage.cachedTokens !== undefined && boundedCount(usage.cachedTokens, usage.inputTokens) === undefined
    || usage.cacheWriteTokens !== undefined && boundedCount(usage.cacheWriteTokens, usage.inputTokens) === undefined
    || usage.reasoningTokens !== undefined && boundedCount(usage.reasoningTokens, usage.totalTokens - usage.inputTokens) === undefined))
    throw new Error('Invalid token usage')
  return usage
}
