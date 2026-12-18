import {Contract} from './linking/contract.ts'
import {valuePageBytes, type Value} from './memory/value.ts'

export type CompactionConfig = Readonly<{
  enabled: boolean
  background: boolean
  pruneFraction: number
  compactFraction: number
  tailFraction: number
  maxTokens: number | null
  resultBytes: number
}>
export type RuntimeConfig = Readonly<{dispatches: number; wakeIntervalMs: number; callsPerInput: number; portMessages: number; portBytes?: number
  compaction: CompactionConfig}>

export type ConfigSnapshot = Readonly<{revision: number; config: RuntimeConfig}>
export type ConfigSource = Readonly<{current: ConfigSnapshot; changed: AbortSignal}>

export const runtimeDefaults: RuntimeConfig = Object.freeze({dispatches: 64, wakeIntervalMs: 1000, callsPerInput: 32768, portMessages: 64,
  compaction: Object.freeze({enabled: true, background: false, pruneFraction: 0.65, compactFraction: 0.85, tailFraction: 0.25, maxTokens: null, resultBytes: valuePageBytes})})

const positive = {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER} as const
const fraction = {type: 'number', exclusiveMinimum: 0, maximum: 1} as const
const windowSchema = {type: 'object', additionalProperties: false, properties: {
  enabled: {type: 'boolean'},
  background: {type: 'boolean'},
  pruneFraction: fraction,
  compactFraction: fraction,
  tailFraction: {type: 'number', minimum: 0, exclusiveMaximum: 1},
  maxTokens: {anyOf: [positive, {type: 'null'}]},
  resultBytes: {...positive, minimum: 4},
}} as const
const windowContract = new Contract({input: windowSchema}, 8192)
const configContract = new Contract({input: {type: 'object', additionalProperties: false,
  properties: {dispatches: positive, wakeIntervalMs: positive, callsPerInput: positive, portMessages: positive, portBytes: positive, compaction: {}}}}, 8192)

export function compactionConfig(value?: Value): CompactionConfig {
  if (value === undefined || value === runtimeDefaults.compaction) return runtimeDefaults.compaction
  windowContract.input(value)
  const merged = {...runtimeDefaults.compaction, ...value as Partial<CompactionConfig>}
  if (merged.pruneFraction > merged.compactFraction) throw new Error('compaction.pruneFraction cannot exceed compaction.compactFraction')
  if (merged.tailFraction >= merged.compactFraction) throw new Error('compaction.tailFraction must stay below compaction.compactFraction')
  return Object.freeze(merged)
}

export function readRuntimeConfig(value?: Value): RuntimeConfig {
  if (value === undefined || value === runtimeDefaults) return runtimeDefaults
  configContract.input(value)
  const config = value as Partial<RuntimeConfig>
  return Object.freeze({...runtimeDefaults, ...config, compaction: compactionConfig(config.compaction)})
}
