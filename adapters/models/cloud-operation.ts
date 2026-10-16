import {createHash} from 'node:crypto'
import type {ChatSubmission, CloudRefusal} from '@berry/cloud-client/gateway'
import type {ToolResult} from '../../machine/control/tool.ts'

/** One machine call has one Cloud operation across process loss and model families. */
export function cloudSubmission(callId: string, prepared: Readonly<{serviceRevision: string; input: string}>): ChatSubmission {
  const bytes = createHash('sha256').update('berry-cloud-machine-call-v1\0').update(callId).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 15) | 128; bytes[8] = (bytes[8]! & 63) | 128
  const hex = bytes.toString('hex'), id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  return {id, periodId: 'current', serviceRevision: prepared.serviceRevision, input: prepared.input}
}

/** Cloud refused the submission and then holds no operation for it: nothing was
 * admitted, reserved or dispatched, so its refusal, such as exhausted credits,
 * is the call's definitive outcome. Any other absence stays unresolved. */
export function refusedSubmission(refusal: CloudRefusal | undefined, state: string): ToolResult | undefined {
  return refusal && state === 'absent'
    ? {isError: true, content: {error: {type: 'cloud_refusal', code: refusal.code, message: refusal.message}}} : undefined
}
