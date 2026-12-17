import {captureWithSize, type Value} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'

const statuses = ['completed', 'failed', 'cancelled', 'deadline', 'unknown'] as const
export type Outcome = Readonly<{status: typeof statuses[number]; value: Value}>
// A lookup can establish that its receipt is gone without resolving the effect.
export const receiptUnavailable = Object.freeze({status: 'unknown', value: 'receipt_unavailable'} as const)
export const outcomeSchema = {
  type: 'object', additionalProperties: false, required: ['status', 'value'],
  properties: {status: {enum: statuses}, value: {}},
} as const

export function captureOutcome(input: unknown, byteLimit: number) {
  const {value, bytes} = captureWithSize(input, byteLimit)
  return {outcome: readOutcome(value), bytes}
}

export function readOutcome(value: Value): Outcome {
  if (!isOutcome(value) || Object.keys(value).length !== 2) throw new Error('Invalid executor outcome')
  return value
}

export function isOutcome(value: unknown): value is Outcome {
  return isObject(value) && Object.hasOwn(value, 'status') && Object.hasOwn(value, 'value') && statuses.some(status => status === value.status)
}

// Executor implementations sanitize messages before crossing this boundary.
// Retain bounded failure evidence, never arbitrary thrown objects or stacks.
export function failure(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message : undefined
    if (typeof message === 'string' && message.trim()) return message.slice(0, 2048)
  } catch { /* A throwing message accessor must not interrupt settlement. */ }
  return 'The operation failed without a readable error message. Inspect the failing call in the runtime logs and have its implementation report the failed operation and how to correct it.'
}

// Kernel refusals carry a stable machine reason alongside their message so
// callers branch on protocol codes instead of regex-matching prose.
export function refusalValue(error: unknown): Value {
  const message = failure(error)
  try {
    const reason = error instanceof Error && 'reason' in error && typeof error.reason === 'string' && error.reason
      ? error.reason : undefined
    return reason ? {error: message, reason} : message
  } catch {return message}
}
