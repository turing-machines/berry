import { setTimeout } from 'node:timers/promises'
import type { Clock } from '../../runtime/time/clock.ts'

export class SystemClock implements Clock {
  now(): number { return Date.now() }
  async wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
    try {await setTimeout(milliseconds, undefined, signal && {signal})}
    catch (error) {
      signal?.throwIfAborted()
      throw error
    }
  }
}
