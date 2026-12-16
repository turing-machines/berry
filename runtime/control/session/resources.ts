import type {SessionResource} from '../executor.ts'
import {now, waitUntil, type Clock} from '../../time/clock.ts'

// Expiry withdraws the cleanup request. Only the physical owner's promise
// confirms release. A caller may stop observing it at the deadline.
export async function withCleanupDeadline(clock: Clock, milliseconds: number,
  work: (signal: AbortSignal, deadline: Promise<never>) => Promise<void>, stop = new AbortController()) {
  const deadline = Promise.resolve().then(() => waitUntil(clock, now(clock) + milliseconds, stop.signal))
    .then(() => {throw new Error('Session resource release deadline reached')})
  void deadline.catch(error => stop.abort(error))
  try {await work(stop.signal, deadline)} finally {stop.abort()}
}

export interface RetainedUse {
  releaseRetained(signal: AbortSignal, sessionEnded: boolean): Promise<void> | undefined
}

// A failed release cannot end observation of the other physical owners.
export async function confirmReleases(pending: readonly Promise<void>[]) {
  const receipts = await Promise.allSettled(pending)
  for (const receipt of receipts) if (receipt.status === 'rejected') throw receipt.reason
}

// Only an admitted use opens its resource. Concurrent uses of the same
// resource share acquisition and the session joins its physical release.
export class SessionResources {
  readonly #session: string
  readonly #uses = new Map<SessionResource<unknown>, Promise<unknown>>()

  constructor(session: string) {
    this.#session = session
  }

  open<T>(resource: SessionResource<T>, signal: AbortSignal): Promise<T> {
    const opened = this.#uses.get(resource)
    if (opened) return opened as Promise<T>
    const opening = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return resource.open(this.#session, signal)
    }).catch(async error => {
      // A later admitted Call may retry only after the failed use is released.
      await resource.close(this.#session, undefined, signal)
      this.#uses.delete(resource)
      throw error
    })
    this.#uses.set(resource, opening)
    return opening
  }

  // Admitted Calls already identify their resource owner in History. Walk
  // those same Calls on recovery, including creates with a lost reply.
  close(calls: Iterable<RetainedUse>, ended: boolean, signal: AbortSignal,
    releaseSession?: (id: string, signal: AbortSignal) => Promise<void> | undefined) {
    const pending: Promise<void>[] = []
    for (const call of calls) {
      try {
        const receipt = call.releaseRetained(signal, ended)
        if (receipt) pending.push(receipt)
      } catch (error) {pending.push(Promise.reject(error))}
    }
    if (ended && releaseSession) {
      try {
        const receipt = releaseSession(this.#session, signal)
        if (receipt) pending.push(receipt)
      } catch (error) {pending.push(Promise.reject(error))}
    }
    if (!pending.length && !this.#uses.size) return
    return this.#close(pending, signal)
  }

  async #close(pending: Promise<void>[], signal: AbortSignal) {
    await confirmReleases(pending)
    await Promise.allSettled(this.#uses.values())
    await using release = new AsyncDisposableStack()
    for (const [resource, opening] of this.#uses) release.defer(async () => {
      await resource.close(this.#session, await opening.catch(() => undefined), signal)
      this.#uses.delete(resource)
    })
  }
}
