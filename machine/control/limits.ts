export type Budget = Readonly<{ calls: number; steps: number; time_ms: number }>

export type Limits = Readonly<{
  calls: number
  steps: number
  concurrency: number
  deadline: number
}>

export function validateLimits(limits: Limits, now: number): void {
  for (const key of ['calls', 'steps', 'concurrency'] as const) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < (key === 'calls' ? 0 : 1)) throw new Error(`Invalid ${key} limit`)
  }
  if (!Number.isSafeInteger(limits.deadline) || limits.deadline <= now) throw new Error('Deadline must be in the future')
}
