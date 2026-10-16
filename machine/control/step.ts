import type { Json } from '../memory/value.ts'
import type { Call, Outcome, Target } from './call.ts'
import type { Tool } from './tool.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { Budget, ChildLimits } from './limits.ts'
import type { Message, PortDefinition, Update } from '../ports/port.ts'
import type { ExecutionObservation } from './observation.ts'
import type {ContentReader, ContentWriter} from '../memory/retained.ts'

export type CallRequest = Readonly<{ target: string | Target; args?: Json; permissions?: readonly string[]; output?: boolean; async?: boolean; limits?: ChildLimits }>
export type StepInput = Readonly<{
  // Control supplies this position's admitted authority. Direct hosts may omit
  // it only when the Step's explicitly bound authority is the whole context.
  permissions?: readonly string[]
  memory?: ContentWriter
  state: Json
  input: Json | undefined
  calls: readonly Call[]
  results: readonly Readonly<{ id: string; outcome: Outcome }>[]
  messages: readonly Message[]
  // Calls retained by this invocation from earlier positions, not a second registry.
  background?: readonly Call[]
  notifications?: readonly Readonly<{id: string; outcome: Outcome}>[]
  // Remaining shared allowances, observed before this proposal. Admission still
  // checks the current limits; elapsed time and concurrent work can reduce them.
  budget: Budget
  // Explicit snapshot supplied by Control. Optional for directly composed Steps.
  observation?: ExecutionObservation
}>
export type Step = Readonly<{
  state: Json
  consume: readonly string[]
  calls: readonly CallRequest[]
  result?: Outcome
  // Successful local output may transfer to another bound Step in the same invocation.
  next?: Readonly<{target: string | Target; args?: Json; permissions?: readonly string[]}>
  consumeMessages?: readonly string[]
  updates?: readonly Update[]
  wait?: boolean
  // Continue once after this proposal is recorded, e.g. to use admitted call
  // identities before their outcomes arrive. This spends the normal step budget.
  again?: boolean
}>

// A step computes a proposal from recorded facts and an explicit budget
// observation. IO belongs in outgoing calls.
// Error messages are bounded recorded diagnostics; implementations must not put
// credentials or host internals in them. Stacks and exception objects stay local.
export type StepHandler = (input: StepInput) => Step | Promise<Step>
// A component-supplied binding names its supplier and the History version since
// which that supplier's configuration is unchanged. It is not part of the Target.
export type Supplier = Readonly<{ component: string; configured: number }>
export type Binding = Readonly<{ id: string; version: string; selection?: string; port?: PortDefinition; supplier?: Supplier }> & (
  | Readonly<{ tool: Tool }>
  | Readonly<{ definition: ToolDefinition; step: StepHandler; resume?: (input: StepInput & Readonly<{ outcome: Outcome }>) => Json | Promise<Json>;
      // Stop the current response in this invocation. Control supplies settled
      // foreground calls; the implementation retains independent async work
      // and returns waiting state without issuing new operations.
      interrupt?: (input: StepInput & Readonly<{outcome: Outcome}>) => Pick<Step, 'state' | 'updates'> | Promise<Pick<Step, 'state' | 'updates'>>;
      // Explicit authored updates additionally require the implementation to
      // accept the predecessor's retained state through resume. Configuration
      // changes alone do not imply this capability.
      sourceUpdates?: true | 'fresh';
      // Public projection may read the state's captured content closure. No
      // external IO, execution, private continuation or new authority is added.
      describeState?: (state: Json, memory: ContentReader) => Json | Promise<Json>
      // The Tool IDs this Step can ever offer its model, when it declares them.
      // Absent when it may call any Tool it is granted. Grants nothing.
      tools?: readonly string[] }>
)

export function targetOf(binding: Binding): Target {
  return { id: binding.id, version: binding.version, kind: 'tool' in binding ? 'tool' : 'step',
    ...(binding.selection === undefined ? {} : {selection: binding.selection}),
    definition: 'tool' in binding ? binding.tool.definition : binding.definition,
    ...('tool' in binding && binding.tool.delegation !== undefined ? {delegation: binding.tool.delegation} : {}),
    ...(binding.port === undefined ? {} : { port: binding.port }) }
}
