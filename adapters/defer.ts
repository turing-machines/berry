import type { Defer } from '../core/ports.ts'

/**
 * The platform's scheduler behind the core's Defer port: setTimeout,
 * unref'd so an armed re-wake or a pending announcement never holds the
 * process open past its work. Cancel is total — safe before and after
 * the timer fires.
 */
export const nodeDefer: Defer = (ms, fn) => {
  const t = setTimeout(fn, ms)
  ;(t as unknown as { unref?: () => void }).unref?.()
  return () => clearTimeout(t)
}
