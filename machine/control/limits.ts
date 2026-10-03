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

// A call may give its child an allowance of its own. The child then has its own
// call and step counters and its own deadline instead of sharing the caller's.
// The declared values are maxima: each is clamped to the caller's, so a tree
// never exceeds what the host declared for any one invocation; it can only run
// several bounded invocations in turn.
export type ChildLimits = Readonly<{ calls: number; steps: number; concurrency: number; timeout: number }>

export function childLimits(request: ChildLimits, parent: Limits, now: number): Limits {
  if (!request || typeof request !== 'object' || Object.keys(request).some(key => !['calls', 'steps', 'concurrency', 'timeout'].includes(key))) throw new Error('Invalid child limits')
  for (const key of ['calls', 'steps', 'concurrency', 'timeout'] as const) {
    if (!Number.isSafeInteger(request[key]) || request[key] < (key === 'calls' ? 0 : 1)) throw new Error(`Invalid child ${key} limit`)
  }
  const limits = { calls: Math.min(request.calls, parent.calls), steps: Math.min(request.steps, parent.steps),
    concurrency: Math.min(request.concurrency, parent.concurrency), deadline: Math.min(now + request.timeout, parent.deadline) }
  validateLimits(limits, now)
  return limits
}
