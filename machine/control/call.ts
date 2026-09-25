import type { Json } from '../history/value.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { PortDefinition } from '../ports/port.ts'

export type Outcome = Readonly<{
  status: 'completed' | 'failed' | 'cancelled' | 'deadline' | 'unknown'
  content: Json
}>

export type Target = Readonly<{
  id: string
  version: string
  kind: 'tool' | 'step'
  definition: ToolDefinition
  port?: PortDefinition
}>

export type Call = Readonly<{
  id: string
  target: Target | null
  args: string | null
  childId: string | null
  dispatched: boolean
  outcome: Outcome | null
  output?: boolean
}>
