import {reference, type Reference} from '../memory/reference.ts'
import {address, type Json} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { PortDefinition } from '../ports/port.ts'
import type {ToolDelegation} from './tool.ts'

export const callProtocol = Object.freeze({admission: 'receipt', completion: 'result-or-event', ownership: 'invocation', default: 'sync', retention: 'content-reference-v1'})

export type Outcome = Readonly<{
  status: 'completed' | 'failed' | 'cancelled' | 'deadline' | 'unknown'
  content: Json
}>

// The resident execution projection indexes a result; History owns its payload.
// Status is needed for scheduling without loading a potentially large result.
export type OutcomeReference = Readonly<{status: Outcome['status']; value: Reference}>
export const outcomeReference = (outcome: Outcome): OutcomeReference => ({status: outcome.status, value: reference(address(outcome))})
export async function readOutcome(outcome: OutcomeReference, read: (ref: string) => Promise<Json>): Promise<Outcome> {
  const value = await read(outcome.value.$ref)
  if (!isObject(value) || value.status !== outcome.status
    || !Object.hasOwn(value, 'content') || Object.keys(value).length !== 2) throw new Error('Retained outcome differs from its execution index')
  return value as Outcome
}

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
  attempts?: readonly Readonly<{id: string; operation: string; at: number; outcome: OutcomeReference}>[]
  retry?: Readonly<{at: number; delay_ms: number; operation: string; mode?: 'recover'}>
  outcome: OutcomeReference | null
  rejected?: true
  reconciliation?: Readonly<{ at: number; reason: string }>
  output?: boolean
  async?: boolean
}>

export type CallDetails = Omit<Call, 'outcome' | 'attempts'> & Readonly<{outcome: Outcome | null;
  attempts?: readonly Readonly<{id: string; operation: string; at: number; outcome: Outcome}>[]}>
export async function readCall(call: Call, read: (ref: string) => Promise<Json>): Promise<CallDetails> {
  const {outcome, attempts, ...identity} = call
  return {...identity, outcome: outcome ? await readOutcome(outcome, read) : null,
    ...(attempts ? {attempts: await Promise.all(attempts.map(async attempt => ({...attempt, outcome: await readOutcome(attempt.outcome, read)})))} : {})}
}

// Admission is not a terminal outcome. The receipt only names the recorded
// invocation; completion, cancellation and resource accounting stay on Call.
export type CallReceipt = Readonly<{ status: 'accepted'; content: Readonly<{ callId: string; executionId: string | null }> }>

export function callReceipt(call: Pick<Call, 'target' | 'rejected' | 'id' | 'childId'>): CallReceipt {
  if (!call.target || call.rejected) throw new Error('A rejected call has no acceptance receipt')
  return { status: 'accepted', content: { callId: call.id, executionId: call.childId } }
}
