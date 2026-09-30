import type { ToolDefinition } from '../machine/control/tool-definition.ts'
import type { ModelSelection } from '../machine/models/catalog.ts'
import type { Questions } from '../machine/models/classification.ts'
import type { CompactionOptions } from '../machine/context/compaction.ts'
import type { PortDefinition } from '../machine/ports/port.ts'
import type { ToolLink, Next } from './links.ts'

// Both implementations expose the same native invocation and connection contract.
type RoutineContract = Readonly<{
  definition: ToolDefinition
  tools: readonly ToolLink[]
  next?: Next
  forward?: readonly string[]
  port?: PortDefinition
}>

export type ModelRoutineDefinition = RoutineContract & Readonly<{
  model: ModelSelection
  instructions: string
  questions?: Questions
  compaction?: CompactionOptions
  conversation?: true
}>

export type CodeRoutineDefinition = RoutineContract & Readonly<{
  language: 'javascript'
  code: string
  module?: string
  modules?: Readonly<Record<string, string>>
}>

export type RoutineDefinition = ModelRoutineDefinition | CodeRoutineDefinition

// Loading instructions may expose granted dependencies, but never invokes them.
export type Instructions = Readonly<{
  definition: Readonly<Pick<ToolDefinition, 'name' | 'title' | 'description'>>
  instructions: string
  tools?: readonly ToolLink[]
}>

export type SourceDefinition = RoutineDefinition | Instructions

// This narrows validated native definitions; parse.ts owns admission of raw data.
export function isRoutine(source: SourceDefinition): source is RoutineDefinition {
  return 'model' in source || 'code' in source
}
