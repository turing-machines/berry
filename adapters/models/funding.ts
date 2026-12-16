import type {Value} from '../../runtime/memory/value.ts'

// The payer admits one provider request after validation and credential lookup.
// An attempt disposed without a terminal measurement may still have been charged.
export type ModelFunding = (ctx: Readonly<{sessionId: string; id: string; attempt: number}>, maxOutputTokens?: number) =>
  Promise<(Disposable & {settle(usage: Value, basis?: 'not_charged'): Promise<void>}) | null>

export const fundingRefused = {status: 'failed', value: {
  error: 'The model funding allowance did not authorize this provider request. Check the spending limit, attempt count and outstanding reservations.',
}} as const
