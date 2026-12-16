import {sessionMeta} from '../../server/session-document.ts'
import {Berry} from './api.ts'
import type {Connection} from './connection.ts'

/** Package views carry session coordinates in the first document. An operator
 * launching a standalone local application supplies its own connection. */
function browserAccess() {
  const url = location.origin + '/.berry'
  const metadata = document.querySelector<HTMLMetaElement>('meta[name="' + sessionMeta + '"]')
  if (!metadata) return
  const access = new URLSearchParams(metadata.content)
  const session = access.get('session'), token = access.get('token')
  if (token) return {session, connection: {url, token}}
}

export function browserSession() {
  const access = browserAccess()
  if (access?.session) return {session: access.session, api: new Berry(access.connection)}
}

/** Standalone packages use the current browser's application-scoped grant. */
export function browserConnection(): Connection | undefined {
  const access = browserAccess()
  if (access) return access.connection
  const fields = new URLSearchParams(location.hash.slice(1))
  const key = 'runtimeConnection'
  if (fields.has('token')) {
    sessionStorage.setItem(key, fields.toString())
    history.replaceState(null, '', location.pathname + location.search)
  }
  const token = new URLSearchParams(sessionStorage.getItem(key) ?? '').get('token')
  if (token) return {url: location.origin + '/.berry', token}
}
