import {utf8Length} from '../../utils/utf8.ts'
import { immutable, type Json } from '../memory/value.ts'
import { executionPermissions, type ExecutionView } from './execution.ts'
import type { Call, Target } from './call.ts'
import type { Tool } from './tool.ts'

export type ExecutionObservation = Readonly<{
  at: number
  execution: string
  root: string
  step: number
  resources: readonly Readonly<{call: string; tool: string; value: Json}>[]
  omitted_resources: number
}>

// Read-side projections supplied by the owners of already invoked Tools. No IO,
// inference, other executions, or additional mutable registry is involved.
export function executionObservation(execution: ExecutionView, resolve: (target: Target) => Tool | undefined, at: number,
  calls: Iterable<Call> = execution.calls): ExecutionObservation {
  const resources: {call: string; tool: string; value: Json}[] = []
  let omitted = 0
  for (const call of calls) {
    if (!call.dispatched || !call.target || call.childId || !executionPermissions(execution).includes(call.target.id)) continue
    const observe = resolve(call.target)?.observe
    if (!observe) continue
    let value: Json
    try {
      const result = observe(call.id)
      if (result === undefined) continue
      value = immutable(result)
      if (utf8Length(JSON.stringify(value)) > 2048) throw new Error('Observation exceeds its bound')
    } catch {
      // A broken observer cannot turn absence of evidence into a healthy status,
      // leak its exception, or prevent unrelated work from making progress.
      value = {status: 'unknown', reason: 'Resource observation unavailable; inspect the resource before acting'}
    }
    if (resources.length >= 32) { omitted++; continue }
    resources.push({call: call.id, tool: call.target.definition.name, value})
  }
  return immutable({at, execution: execution.id, root: execution.rootId, step: execution.steps,
    resources, omitted_resources: omitted})
}
