/** A native callback carries a single-use, proof-bound code, never a session. */
export type AccountAuthorization = Readonly<{url: string; state: string; challenge: string; callback: string}>
export function accountAuthorization(value: string, applicationOrigin: string): AccountAuthorization {
  const url = new URL(value)
  if (url.origin !== applicationOrigin || url.pathname !== '/connect' || url.hash || url.username || url.password ||
    [...url.searchParams.keys()].some(key => !['state', 'code_challenge', 'port', 'native', 'provider', 'error'].includes(key)) ||
    new Set(url.searchParams.keys()).size !== url.searchParams.size) throw new Error('This sign-in connection is invalid. Start again in Berry.')
  const state = url.searchParams.get('state') ?? '', challenge = url.searchParams.get('code_challenge') ?? ''
  const port = url.searchParams.get('port'), native = url.searchParams.get('native'), provider = url.searchParams.get('provider')
  if (![state, challenge].every(value => /^[A-Za-z0-9_-]{43}$/.test(value)) || provider && !['google', 'apple'].includes(provider) ||
    (native === 'berry' ? port !== null : native !== null || !port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535))
    throw new Error('This sign-in connection is invalid. Start again in Berry.')
  url.searchParams.delete('error')
  return {url: url.href, state, challenge, callback: native === 'berry' ? 'berry://account/callback' : `http://127.0.0.1:${port}/account/callback`}
}
export function accountAuthorizationReturn(opening: AccountAuthorization, code: string): string {
  if (!/^[A-Za-z0-9]{32}$/.test(code)) throw new Error('Sign-in could not be confirmed. Start again in Berry.')
  const url = new URL(opening.callback)
  url.searchParams.set('state', opening.state); url.searchParams.set('code', code)
  return url.href
}
