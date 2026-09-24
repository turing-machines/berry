import { setTimeout } from 'node:timers/promises'
import type { Clock } from '../../machine/control/clock.ts'

export class SystemClock implements Clock {
  now(): number { return Date.now() }
  async wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
    await setTimeout(milliseconds, undefined, signal ? { signal } : {})
  }
}
