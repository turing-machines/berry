import {randomUUID} from 'node:crypto'

export type BrowserLoginStart = {status: 'pending'; loginId: string; url: string; origin: string}
export type BrowserLoginStatus<T> = BrowserLoginStart | {status: 'completed'; account: T} | {status: 'failed'; error: string}

type Attempt<T> = {id: string; stop: AbortController; status: BrowserLoginStatus<T>}

export class BrowserLogin<T> {
  #current: Attempt<T> | undefined

  async start(origin: string, signal: AbortSignal, run: (lifetime: AbortSignal, show: (url: string) => void) => Promise<T>): Promise<BrowserLoginStart> {
    signal.throwIfAborted()
    this.#current?.stop.abort()
    const stop = new AbortController()
    const pending: BrowserLoginStart = {status: 'pending', loginId: randomUUID(), origin, url: ''}
    const current: Attempt<T> = {id: pending.loginId, stop, status: pending}
    this.#current = current
    const ready = Promise.withResolvers<BrowserLoginStart>()
    const cancel = () => {stop.abort(); ready.reject(new Error('Sign-in cancelled'))}
    signal.addEventListener('abort', cancel, {once: true})
    stop.signal.addEventListener('abort', () => ready.reject(new Error('Sign-in cancelled')), {once: true})
    void run(stop.signal, url => {pending.url = url; ready.resolve(pending)}).then(account => {
      current.status = {status: 'completed', account}
    }, error => {
      current.status = {status: 'failed', error: error instanceof Error ? error.message : 'Sign-in failed'}
      ready.reject(error)
    })
    try {return await ready.promise} finally {signal.removeEventListener('abort', cancel)}
  }

  status(id: string) {return this.#current?.id === id ? this.#current.status : undefined}
  cancel(id?: string) {
    if (!this.#current || id !== undefined && this.#current.id !== id) return false
    this.#current.stop.abort()
    this.#current = undefined
    return true
  }
}
