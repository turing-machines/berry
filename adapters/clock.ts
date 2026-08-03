import type { DeviceRun } from './devices.ts'

/**
 * The clock — the machine's RTC, a device on the peripheral bus. One
 * function: wait until an ABSOLUTE moment, then land the tick and exit.
 * The machine itself is timeless — blocks carry order, never wall time —
 * so time enters the world only as content: the target in a spawn's args,
 * the tick text this device lands, a `date` read on the shell.
 *
 * The target is absolute BY CONTRACT, and that is what makes an alarm
 * survive a crash on time: a run's args live at its call site forever,
 * and a restart re-opens the surviving runs (the run table) — an absolute
 * target lands where it always aimed, while a relative one would drift
 * by the downtime. A target the downtime overran ticks immediately,
 * stamped late: an alarm is at-least-once, never silently dropped.
 */
export function clockDevice(): DeviceRun {
  return (_text, args, io) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let dead = false
    // The device's own charitable dialect: named it is "at"; positional —
    // a bare string or an array's first — IS the target.
    const given =
      typeof args === 'string' ? args : Array.isArray(args) ? args[0] : (args.at ?? args.AT)
    const target =
      typeof given === 'number'
        ? epoch(given)
        : typeof given === 'string' && given.trim()
          ? /^\d+$/.test(given.trim())
            ? epoch(Number(given.trim()))
            : Date.parse(given)
          : NaN
    if (!Number.isFinite(target)) {
      // Deferred so the caller's pipe state stands before the exit lands.
      queueMicrotask(() =>
        io.exit({
          code: null,
          cause: `the clock needs "at" — an ABSOLUTE moment, ISO 8601 or unix seconds; got ${JSON.stringify(given ?? null)}`,
        }),
      )
      return { write: () => {}, kill: () => {} }
    }
    // Chunked wait: one setTimeout caps at ~24.8 days; a far target loops.
    const arm = () => {
      if (dead) return
      const left = target - Date.now()
      if (left <= 0) {
        const late = Date.now() - target
        const iso = new Date(target).toISOString()
        io.chunk(late > 2000 ? `tick @ ${iso} (late by ${Math.round(late / 1000)}s)` : `tick @ ${iso}`)
        io.exit({ code: 0 })
        return
      }
      timer = setTimeout(arm, Math.min(left, 2 ** 31 - 1))
    }
    queueMicrotask(arm)
    return {
      write: () => {},
      kill: () => {
        if (dead) return
        dead = true
        if (timer) clearTimeout(timer)
        io.exit({ code: null, cause: 'killed' })
      },
    }
  }
}

/** Unix time, charitably: seconds since the epoch, milliseconds if it only reads that way. */
const epoch = (n: number): number => (n < 1e12 ? n * 1000 : n)
