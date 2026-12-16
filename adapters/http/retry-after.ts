// Spread reconnects across the second half of a growing interval. An
// explicit server delay remains a lower bound, including for the first try.
export function backoffDelay(failures: number, minimum: number): number {
  const interval = Math.min(500 * 2 ** Math.min(Math.max(0, failures - 1), 6), 30_000)
  return Math.max(minimum, interval / 2) + Math.floor(Math.random() * interval / 2)
}

// Retry-After is a lower bound, in seconds or as an HTTP date. An excessive
// value remains excessive so admission never turns it into an earlier retry.
export function retryAfter(header: string | null | undefined, now: number): number | null {
  if (!header) return null
  const value = header.trim()
  if (/^\d+$/.test(value)) return Number(value) * 1000
  // Date.parse also accepts bare numbers, signed offsets and calendar dates.
  // Only the three HTTP-date forms can authorize a date-based retry.
  const stamp = new Date(value.endsWith('GMT') ? value : value + ' GMT')
  if (!Number.isFinite(stamp.getTime())) return null
  const canonical = stamp.toUTCString()
  if (value !== canonical) {
    const [day, date, month, year, time] = canonical.split(' ')
    const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][stamp.getUTCDay()]
    if (value !== weekday + ', ' + date + '-' + month + '-' + year!.slice(-2) + ' ' + time + ' GMT'
      && value !== day!.slice(0, 3) + ' ' + month + ' ' + date!.replace(/^0/, ' ') + ' ' + time + ' ' + year) return null
  }
  return Math.max(0, stamp.getTime() - now)
}
