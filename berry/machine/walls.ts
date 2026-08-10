import { fault } from "../core/fault.ts"
import type { ModelEvent } from "../ports/model.ts"

/**
 * Two walls, two owners (§10.11). The configured deadline measures
 * silence — every arriving chunk refreshes it, so length never kills
 * healthy work; only a stopped stream is `model_timeout`, the wire's fault.
 * Aliveness without output past its wall is `model_no_progress`, the
 * window's fault. An outer abort is never reported as a stall — the
 * caller checks its own signal before reading a wall fault.
 */
export type Walls = Readonly<{ silenceMs: number; progressMs: number }>

/** The wall fault codes, minted only below — the ladder dispatches on
 * them (§10.13) and imports them from here. */
export const MODEL_TIMEOUT = "model_timeout"
export const MODEL_NO_PROGRESS = "model_no_progress"

export async function* wallEvents(events: AsyncIterable<ModelEvent>, walls: Walls, abort?: () => void): AsyncIterable<ModelEvent> {
  const iterator = events[Symbol.asyncIterator]()
  let progressDeadline = Date.now() + walls.progressMs
  try {
    while (true) {
      const result = await race(iterator.next(), walls.silenceMs, progressDeadline)
      if (result.done === true) return
      const event = result.value
      if (event.kind !== "reasoning") progressDeadline = Date.now() + walls.progressMs
      yield event
    }
  } catch (error) {
    // §10.11: a fired wall aborts the provider request FIRST, so the
    // wedged read rejects and the generator can complete — kept pending,
    // a hung SDK await would absorb the cleanup below and the fault
    // could never escape the stream it convicts.
    abort?.()
    throw error
  } finally {
    await iterator.return?.(undefined).catch(() => undefined)
  }
}

const race = async (
  next: Promise<IteratorResult<ModelEvent>>,
  silenceMs: number,
  progressDeadline: number,
): Promise<IteratorResult<ModelEvent>> => {
  let silenceTimer: ReturnType<typeof setTimeout> | undefined
  let progressTimer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      next,
      new Promise<never>((_resolve, reject) => {
        silenceTimer = setTimeout(() => reject(fault(MODEL_TIMEOUT, { silenceMs })), silenceMs)
      }),
      new Promise<never>((_resolve, reject) => {
        const ms = Math.max(0, progressDeadline - Date.now())
        progressTimer = setTimeout(() => reject(fault(MODEL_NO_PROGRESS, {})), ms)
      }),
    ])
  } finally {
    clearTimeout(silenceTimer)
    clearTimeout(progressTimer)
  }
}
