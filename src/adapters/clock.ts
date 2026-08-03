import type { DeviceRun } from './devices.ts'

/**
 * The clock — the machine's RTC, a device on the peripheral bus. One
 * function: wait until an ABSOLUTE moment, then return the tick. The
 * machine itself is timeless — blocks carry order, never wall time — so
 * time enters the world only as content: the target in a spawn's args,
 * the tick text this device returns, a `date` read on the shell.
 *
 * The target is absolute BY CONTRACT, and that is what makes an alarm
 * survive a crash on time: a job's args live at its call site forever,
 * and a restart re-runs the surviving jobs (the run table) — an absolute
 * target lands where it always aimed, while a relative one would drift
 * by the downtime. A target the downtime overran ticks immediately,
 * stamped late: an alarm is at-least-once, never silently dropped.
 */
export function clockDevice(): DeviceRun {
  return async (_text, args) => {
    const given = args.at ?? args.AT
    const target =
      typeof given === 'number'
        ? epoch(given)
        : typeof given === 'string' && given.trim()
          ? /^\d+$/.test(given.trim())
            ? epoch(Number(given.trim()))
            : Date.parse(given)
          : NaN
    if (!Number.isFinite(target))
      throw new Error(
        `the clock needs "at" — an ABSOLUTE moment, ISO 8601 or unix seconds; got ${JSON.stringify(given ?? null)}`,
      )
    // Chunked wait: one setTimeout caps at ~24.8 days; a far target loops.
    for (;;) {
      const left = target - Date.now()
      if (left <= 0) break
      await new Promise((r) => setTimeout(r, Math.min(left, 2 ** 31 - 1)))
    }
    const late = Date.now() - target
    const iso = new Date(target).toISOString()
    return late > 2000 ? `tick @ ${iso} (late by ${Math.round(late / 1000)}s)` : `tick @ ${iso}`
  }
}

/** Unix time, charitably: seconds since the epoch, milliseconds if it only reads that way. */
const epoch = (n: number): number => (n < 1e12 ? n * 1000 : n)
