import type { Json } from '../memory/value.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { PortDefinition } from '../ports/port.ts'
import type {ToolDelegation} from './tool.ts'

export const callProtocol = Object.freeze({admission: 'receipt', completion: 'result-or-event', ownership: 'invocation', default: 'sync'})

export type Outcome = Readonly<{
  status: 'completed' | 'failed' | 'cancelled' | 'deadline' | 'unknown'
  content: Json
}>

export type Target = Readonly<{
  id: string
  version: string
  kind: 'tool' | 'step'
  selection?: string
  definition: ToolDefinition
  delegation?: ToolDelegation
  port?: PortDefinition
}>

export type Call = Readonly<{
  id: string
  target: Target | null
  args: string | null
  childId: string | null
  dispatched: boolean
  recoveries?: number
  // Prior resource outcomes remain original; the logical call is pending until
  // its final attempt. Retry admission consumes the same shared call allowance.
  attempts?: readonly Readonly<{id: string; operation: string; at: number; outcome: Outcome}>[]
  retry?: Readonly<{at: number; delay_ms: number; operation: string; mode?: 'recover'}>
  outcome: Outcome | null
  rejected?: true
  reconciliation?: Readonly<{ at: number; reason: string }>
  output?: boolean
  async?: boolean
}>

// Admission is not a terminal outcome. The receipt only names the recorded
// invocation; completion, cancellation and resource accounting stay on Call.
export type CallReceipt = Readonly<{ status: 'accepted'; content: Readonly<{ callId: string; executionId: string | null }> }>

export function callReceipt(call: Call): CallReceipt {
  if (!call.target || call.rejected) throw new Error('A rejected call has no acceptance receipt')
  return { status: 'accepted', content: { callId: call.id, executionId: call.childId } }
}
