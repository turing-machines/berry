import type {Schema} from '../linking/contract.ts'
import type {ModelConfig} from '../models/config.ts'

export type RoutineSpec = Readonly<{
  kind: 'generation' | 'classification'
  instructions: string
  stream: boolean
  interactive: boolean
  config?: ModelConfig
  outputSchema?: Schema
}>
