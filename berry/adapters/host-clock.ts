import type { ClockSource } from "../world/clock.ts"

export class HostClock implements ClockSource {
  now(): Date {
    return new Date()
  }
}
