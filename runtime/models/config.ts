import {Contract, type Schema} from '../linking/contract.ts'
import type {Value} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'

export const modelBindingSlot = '__model__'
export type ModelConfig = Readonly<Record<string, Value>>

export function mergeModelConfig(base?: ModelConfig, patch?: ModelConfig): ModelConfig | undefined {
  if (!base && !patch) return undefined
  const out: Record<string, Value> = {...(base ?? {})}
  if (patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete out[k]
      else out[k] = v
    }
  }
  return Object.keys(out).length ? Object.freeze(out) : undefined
}

export function validateModelConfig(schema: unknown, config: ModelConfig | undefined): void {
  if (!config || !isObject(schema)) return
  Contract.inputValidator(schema as Schema)(config)
}

export function pruneModelConfig(schema: unknown, config: ModelConfig | undefined): ModelConfig | undefined {
  if (!config) return undefined
  if (!isObject(schema)) return config
  const validate = Contract.inputValidator(schema as Schema)
  try {
    validate(config)
    return config
  } catch {}
  const kept: Record<string, Value> = {}
  for (const [k, v] of Object.entries(config)) {
    try {
      validate({[k]: v})
      kept[k] = v
    } catch {}
  }
  return Object.keys(kept).length ? Object.freeze(kept) : undefined
}
