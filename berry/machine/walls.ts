import { fault } from "../core/fault.ts"
import type { LlmEvent } from "../ports/llm.ts"

/**
 * Two walls, two owners (§10.11). The configured deadline measures
 * silence — every arriving chunk refreshes it, so length never kills
 * healthy work; only a stopped stream is `llm_timeout`, the wire's fault.
 * Aliveness without output past its wall is `llm_no_progress`, the
 * window's fault. An outer abort is never reported as a stall — the
 * caller checks its own signal before reading a wall fault.
 */
export type Walls = Readonly<{ silenceMs: number; progressMs: number }>

export async function* wallEvents(events: AsyncIterable<LlmEvent>, walls: Walls): AsyncIterable<LlmEvent> {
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
  } finally {
    await iterator.return?.(undefined)
  }
}

const race = async (
  next: Promise<IteratorResult<LlmEvent>>,
  silenceMs: number,
  progressDeadline: number,
): Promise<IteratorResult<LlmEvent>> => {
  let silenceTimer: NodeJS.Timeout | undefined
  let progressTimer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      next,
      new Promise<never>((_resolve, reject) => {
        silenceTimer = setTimeout(() => reject(fault("llm_timeout", { silenceMs })), silenceMs)
      }),
      new Promise<never>((_resolve, reject) => {
        const ms = Math.max(0, progressDeadline - Date.now())
        progressTimer = setTimeout(() => reject(fault("llm_no_progress", {})), ms)
      }),
    ])
  } finally {
    clearTimeout(silenceTimer)
    clearTimeout(progressTimer)
  }
}
