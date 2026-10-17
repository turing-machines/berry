import {accountAuthorization, accountAuthorizationReturn} from './account-authorization.ts'
import {path} from '@berry/cloud-client/api'

export type AccountSessionHost = Readonly<{
  request: typeof fetch
  secret: {read(key: string): Promise<string | null>; write(key: string, value: string): Promise<void>; remove(key: string): Promise<void>}
  random(): string
  digest(value: string): Promise<string>
  authenticate(url: string, callback: string, signal: AbortSignal): Promise<string | null>
}>

async function responseJSON(response: Response, maximum: number, signal?: AbortSignal | null): Promise<any> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Account response is missing')
  let bytes = 0, content = ''
  const decoder = new TextDecoder()
  try {
    for (;;) {
      signal?.throwIfAborted()
      const part = await reader.read(); if (part.done) break
      bytes += part.value.byteLength
      if (bytes > maximum) throw new Error('Account response exceeds its allowance')
      content += decoder.decode(part.value, {stream: true})
    }
    return JSON.parse(content + decoder.decode())
  } finally {await reader.cancel().catch(() => {}); reader.releaseLock()}
}

/** Native transport custody only. The shared account controller still owns
 * profile, plans, machines, sign-out and their original pending operations. */
export class AccountSession {
  readonly #host: AccountSessionHost
  constructor(host: AccountSessionHost) {this.#host = host}
  async #key(origin: string): Promise<string> {return 'berry.account.' + await this.#host.digest(origin)}
  async #accept(response: Response, origin: string, signal?: AbortSignal | null): Promise<void> {
    const token = response.headers.get('set-auth-token')
    if (!response.ok || !token || !/^[^\s]{1,4096}$/.test(token)) throw new Error('Sign-in could not be confirmed')
    const result = await responseJSON(response.clone(), 65536, signal)
    if (typeof result?.user?.id !== 'string' || result.user.emailVerified !== true) throw new Error('A verified account is required')
    const key = await this.#key(origin)
    signal?.throwIfAborted()
    await this.#host.secret.write(key, token)
  }
  request: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.username || url.password || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))
      throw new Error('Account requests require a secure Cloud origin')
    const headers = new Headers(init?.headers), key = await this.#key(url.origin), token = await this.#host.secret.read(key)
    init?.signal?.throwIfAborted()
    headers.delete('cookie'); headers.delete('authorization'); headers.set('origin', url.origin)
    if (token) headers.set('authorization', 'Bearer ' + token)
    const response = await this.#host.request(input, {...init, credentials: 'omit', redirect: 'error', headers})
    if (url.pathname === path('auth.signIn') && response.ok) await this.#accept(response, url.origin, init?.signal)
    if (url.pathname === path('auth.signOut') && response.ok) await this.#host.secret.remove(key)
    return response
  }
  social = async (origin: string, provider: 'google' | 'apple', signal: AbortSignal): Promise<void> => {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(300000)])
    const discovery = await this.#host.request(origin + path('auth.providers'), {credentials: 'omit', redirect: 'error', signal: stop})
    if (!discovery.ok) throw new Error('Cloud sign-in is unavailable')
    const config = await responseJSON(discovery, 4096, stop)
    if (!Array.isArray(config?.providers) || !config.providers.includes(provider) || typeof config.applicationOrigin !== 'string') throw new Error('This sign-in provider is unavailable')
    const app = new URL(config.applicationOrigin)
    if (app.origin !== config.applicationOrigin || app.protocol !== 'https:') throw new Error('Cloud sign-in needs its application origin')
    const state = this.#host.random(), verifier = this.#host.random(), challenge = await this.#host.digest(verifier)
    if (![state, verifier, challenge].every(value => /^[A-Za-z0-9_-]{43}$/.test(value))) throw new Error('Native sign-in needs a complete S256 proof')
    const url = new URL('/connect', app)
    url.search = new URLSearchParams({state, code_challenge: challenge, native: 'berry', provider}).toString()
    const opening = accountAuthorization(url.href, app.origin)
    stop.throwIfAborted()
    const returned = await this.#host.authenticate(url.href, opening.callback, stop)
    stop.throwIfAborted()
    if (!returned) throw new Error('Sign-in was cancelled. Try again.')
    const target = new URL(returned), code = target.searchParams.get('code') ?? ''
    if (returned !== accountAuthorizationReturn(opening, code)) throw new Error('This sign-in return belongs to another attempt')
    // No retry: the server consumes this proof-bound code exactly once. Only the
    // signed session header is retained, inside native secure storage.
    const response = await this.#host.request(origin + path('auth.nativeToken'), {method: 'POST', credentials: 'omit', redirect: 'error', signal: stop,
      headers: {'content-type': 'application/json'}, body: JSON.stringify({token: code, state, code_verifier: verifier})})
    await this.#accept(response, origin, stop)
  }
}
