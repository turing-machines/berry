import type { Clock } from "../world/clock.ts"

/** The host's clock driving the world's clock port (world/clock.ts):
 * the epoch instant and the host's UTC offset AT that instant, so DST
 * shifts follow the host. An implementation — configured by the composition
 * roots (the machine, the shell roads), never ambient: a `Date.now`
 * default inside the machine would run production on a clock the
 * tests never saw. */
export const hostClock: Clock = () => {
  const now = new Date()
  return { epochMs: now.getTime(), offsetMinutes: -now.getTimezoneOffset() }
}
