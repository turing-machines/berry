import type { ToolName } from '../core/block.ts'
import type { JsonObject, JsonValue } from '../core/codec.ts'

export type TargetRule = Readonly<{
  field: string
  source: string
  optional?: boolean
  default?: 'assistant'
}>

export type SystoolContract = Readonly<{
  name: ToolName
  description: string
  input: JsonObject
  targets: readonly TargetRule[]
  success: string
}>

export function renderContract(contract: SystoolContract): JsonValue {
  return {
    name: contract.name,
    description: contract.description,
    input: contract.input,
  }
}
