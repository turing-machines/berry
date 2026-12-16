import {now, waitUntil, type Clock} from './clock.ts'

export type TimerView = Readonly<{id: number; deadline: number}>

// Historical and live waits share a Call-scoped identity and absolute deadline.
export function readTimer(view: TimerView): TimerView {
  if (!Number.isSafeInteger(view?.id) || view.id < 1) throw new Error('Timer identity must be a positive safe integer')
  if (!Number.isSafeInteger(view.deadline)) throw new Error('Timer deadline must be a safe integer')
  return Object.freeze(view)
}

export class Timer {
  // Relative delays use the runtime clock once at admission and retain the
  // exact absolute deadline across suspension and restarts.
  static next(sequence: number, clock: Clock, ms: number): TimerView {
    const id = sequence + 1
    if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('Timer delay must be a nonnegative safe integer')
    return readTimer({id, deadline: Math.ceil(now(clock) + ms)})
  }

  readonly view: TimerView
  readonly #stop = new AbortController()

  constructor(view: TimerView) {this.view = readTimer(view)}

  wait(clock: Clock, signal: AbortSignal): Promise<void> {
    return waitUntil(clock, this.view.deadline, AbortSignal.any([signal, this.#stop.signal]))
  }

  close(reason: unknown = new Error('Timer is closed')): void {this.#stop.abort(reason)}
}
