export interface Clock {
  now(): number
  wait(milliseconds: number, signal?: AbortSignal): Promise<void>
}

// Resolves once the clock reaches `deadline`. A wait may return before its
// duration (a coarse or controlled clock), so the clock's time decides.
export async function until(clock: Clock, deadline: number, signal: AbortSignal): Promise<void> {
  while (clock.now() < deadline) await clock.wait(Math.min(2 ** 31 - 1, Math.max(1, deadline - clock.now())), signal)
}
