import type { Json } from '../memory/value.ts'
import type { Call, Outcome, Target } from './call.ts'
import type { Tool } from './tool.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { Message, PortDefinition, Update } from '../ports/port.ts'

export type CallRequest = Readonly<{ target: string; args?: Json; permissions?: readonly string[]; output?: boolean }>
export type StepInput = Readonly<{
  state: Json
  input: Json | undefined
  calls: readonly Call[]
  results: readonly Readonly<{ id: string; outcome: Outcome }>[]
  messages: readonly Message[]
}>
export type Step = Readonly<{
  state: Json
  consume: readonly string[]
  calls: readonly CallRequest[]
  result?: Outcome
  consumeMessages?: readonly string[]
  updates?: readonly Update[]
  wait?: boolean
}>

// A step computes a proposal from recorded facts. IO belongs in outgoing calls.
export type StepHandler = (input: StepInput) => Step | Promise<Step>
// A host supplies the implementation and resource bounds of portable code.
// Compilation cannot perform IO or run the authored step.
export type CodeRuntime = Readonly<{ version: string; compile: (source: string) => StepHandler }>
export type Binding = Readonly<{ id: string; version: string; port?: PortDefinition }> & (
  | Readonly<{ tool: Tool }>
  | Readonly<{ definition: ToolDefinition; step: StepHandler; resume?: (input: StepInput & Readonly<{ outcome: Outcome }>) => Json }>
)

export function targetOf(binding: Binding): Target {
  return { id: binding.id, version: binding.version, kind: 'tool' in binding ? 'tool' : 'step',
    definition: 'tool' in binding ? binding.tool.definition : binding.definition,
    ...(binding.port === undefined ? {} : { port: binding.port }) }
}
