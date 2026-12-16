export interface Clock {
  // Milliseconds in one consistent time domain. Honor cancellation; a zero
  // delay still yields to the host event loop rather than only a microtask.
  now(): number
  wait(milliseconds: number, signal: AbortSignal): Promise<void>
}

export function now(clock: Clock): number {
  const value = clock.now()
  if (!Number.isFinite(value)) throw new Error('Clock returned an invalid time')
  return value
}

export async function waitUntil(clock: Clock, deadline: number, signal: AbortSignal): Promise<void> {
  for (;;) {
    signal.throwIfAborted()
    const remaining = deadline - now(clock)
    if (remaining <= 0) return
    // Native timer ranges need bounded slices; an early wake is not a deadline.
    await clock.wait(Math.min(remaining, 2 ** 31 - 1), signal)
  }
}
