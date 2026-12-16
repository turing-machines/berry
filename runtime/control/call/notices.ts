import {isObject} from '../../../utils/object.ts'
import type {Value} from '../../memory/value.ts'
import {isOutcome, type Outcome} from '../outcome.ts'

const control = /[\x00-\x1f\x7f-\x9f]/u
const nonneg = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

// Retry notices: bounded public explanation for session observers while retrying.
export type Retry = Readonly<{attempt: number; at: number; reason?: string}>
export type RetryNotice = Retry & Readonly<{reason: string}>

export const retryNoticeLayout = {minAttempt: 2, minTimestamp: 0, reasonLength: 1024, control: control.source} as const

export function isRetryNotice(value: unknown): value is RetryNotice {
  return isObject(value) && Number.isSafeInteger(value.attempt) && Number(value.attempt) >= retryNoticeLayout.minAttempt
    && Number.isSafeInteger(value.at) && Number(value.at) >= retryNoticeLayout.minTimestamp && typeof value.reason === 'string'
    && value.reason.length > 0 && value.reason.length <= retryNoticeLayout.reasonLength && !control.test(value.reason)
}

export type RetryMode = 'temporary' | 'admission' | 'backoff'

export function canRetry(attempt: number, at: number, deadline: number, admissionWaits = 0, mode?: RetryMode): boolean {
  // Retained waits have already been scheduled. Validate the outer bound on restore.
  const maxAttempts = mode === 'temporary' ? 4 : 10
  return Number.isSafeInteger(attempt) && attempt >= retryNoticeLayout.minAttempt && Number.isSafeInteger(admissionWaits)
    && admissionWaits >= 0 && admissionWaits < attempt && attempt - admissionWaits <= maxAttempts
    && nonneg(at) && at < deadline
}

// Progress notices: ephemeral, non-persistent execution progress for live observers.
const progressPhases = ['connecting', 'reasoning', 'tool_args', 'generating', 'running'] as const
export type ProgressPhase = typeof progressPhases[number]
export type ProgressNotice = Readonly<{call: string; phase: ProgressPhase; bytes?: number; detail?: string}>

export const progressNoticeLayout = {phases: [...progressPhases], detailLength: 128, control: control.source} as const

export function isProgressNotice(value: unknown): value is ProgressNotice {
  if (!isObject(value) || typeof value.call !== 'string' || !value.call || value.call.length > 256 || control.test(value.call)) return false
  if (typeof value.phase !== 'string' || !progressPhases.includes(value.phase as ProgressPhase)) return false
  if (value.bytes !== undefined && !nonneg(value.bytes)) return false
  if (value.detail !== undefined && (typeof value.detail !== 'string' || value.detail.length > progressNoticeLayout.detailLength || control.test(value.detail))) return false
  return true
}

// Activity notices: authoritative call lifecycle projected from committed History entries.
const activityPhases = ['started', 'finished'] as const
type ActivityPhase = typeof activityPhases[number]
export type ActivityNotice = Readonly<{
  call: string
  parent: string | null
  binding: string
  name?: string
  tool?: true
  phase: ActivityPhase
  startedAt?: number
  durationMs?: number
  status?: Outcome['status']
  input?: Value
  outcome?: Outcome
}>

export const activityNoticeLayout = {phases: [...activityPhases], control: control.source} as const

export function isActivityNotice(value: unknown): value is ActivityNotice {
  if (!isObject(value) || typeof value.call !== 'string' || !value.call || control.test(value.call)) return false
  if (value.parent !== null && (typeof value.parent !== 'string' || !value.parent || control.test(value.parent))) return false
  if (typeof value.binding !== 'string' || !value.binding || control.test(value.binding)) return false
  if (value.name !== undefined && (typeof value.name !== 'string' || !value.name || control.test(value.name))) return false
  if (value.tool !== undefined && value.tool !== true) return false
  if (typeof value.phase !== 'string' || !activityPhases.includes(value.phase as ActivityPhase)) return false
  if (value.startedAt !== undefined && !nonneg(value.startedAt)) return false
  if (value.durationMs !== undefined && !nonneg(value.durationMs)) return false
  if (value.outcome !== undefined && !isOutcome(value.outcome)) return false
  return true
}
