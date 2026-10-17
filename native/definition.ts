import type { ToolDefinition } from '../machine/control/tool-definition.ts'
import type { ModelSelection } from '../machine/models/catalog.ts'
import type { CompactionOptions } from '../machine/context/compaction.ts'
import type { PortDefinition } from '../machine/ports/port.ts'
import type { ToolLink, Next } from './links.ts'
import {definitionFields} from '../machine/control/tool-definition.ts'

export const sourceFields: Readonly<Record<'instructions' | 'model' | 'code', readonly string[]>> = Object.freeze({
  instructions: Object.freeze(['name', 'title', 'description', 'tools']),
  model: Object.freeze([...definitionFields, 'model', 'configure', 'route', 'tools', 'permissions', 'compaction', 'port', 'conversation', 'next']),
  code: Object.freeze([...definitionFields, 'language', 'tools', 'permissions', 'port', 'conversation', 'next', 'catalog']),
})

// Both implementations expose the same native invocation and connection contract.
type RoutineContract = Readonly<{
  definition: ToolDefinition
  tools: readonly ToolLink[]
  permissions?: readonly string[]
  next?: Next
  port?: PortDefinition
  conversation?: true
}>

export type ModelRoutineDefinition = RoutineContract & Readonly<{
  model: ModelSelection
  configure?: Readonly<{routine: string; fields: readonly string[]}>
  // A conversation's router: each batch of messages the person sends is first
  // routed to an answer here, a new thread or one of its open threads; thread
  // names the asynchronous Tool connection that delivers it to that thread.
  route?: Readonly<{routine: string; thread: string}>
  instructions: string
  compaction?: CompactionOptions
}>

export type CodeRoutineDefinition = RoutineContract & Readonly<{
  language: 'javascript'
  code: string
  catalog?: true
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
