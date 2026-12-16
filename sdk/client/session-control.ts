import type {Client} from '../../runtime/control/client.ts'
import {activeSessionStatuses} from '../../runtime/control/session/activity.ts'
import {pageLimit} from '../../runtime/control/session-page.ts'
import {problemOf} from '../../adapters/http/problem.ts'

export class SessionSelectionError extends Error {}
type Catalog = Pick<Client, 'listSessions'>

const prefix = 'sha256:'
const hex = /^[0-9a-f]{64}$/

// The display width is independent of what uniquely identifies a session today.
export function displaySessionId(id: string): string {
  const value = id.slice(prefix.length)
  return id.startsWith(prefix) && hex.test(value) ? value.slice(0, 12) : id
}

export async function resolveSessionId(argument: string, client: Catalog, signal: AbortSignal): Promise<string> {
  if (hex.test(argument)) return prefix + argument
  if (!/^[0-9a-f]{4,63}$/.test(argument)) return argument
  const idPrefix = prefix + argument
  // A continuation already proves ambiguity. One row is sufficient.
  const {items, next} = await client.listSessions({idPrefix, limit: 1}, signal)
  if (!items.length) throw new SessionSelectionError('No session matches ' + argument + '.')
  if (items.length > 1 || next !== null)
    throw new SessionSelectionError('Ambiguous session ID ' + argument + '. Use more characters or copy a full session ID.')
  const id = items[0]!.id
  if (!id.startsWith(idPrefix) || !hex.test(id.slice(prefix.length))) throw new Error('The runtime returned an unexpected session ID.')
  return id
}

export function sessionInactive(error: unknown): boolean {
  const reason = error instanceof Error && 'reason' in error ? error.reason : problemOf(error).reason
  return reason === 'SESSION_INACTIVE' || reason === 'SESSION_NOT_FOUND' || reason === 'SESSION_FINISHED'
}

// Creation order keeps the cursor stable when a stopped session disappears.
// Count an accepted stop separately from a session that finished in the meantime.
export async function stopActiveSessions(client: Catalog, except: string | undefined, signal: AbortSignal,
  stop: (id: string) => Promise<void>, report: (id: string, error: unknown) => void) {
  let after: string | null = null, requested = 0, failed = 0
  do {
    const page = await client.listSessions({limit: pageLimit.maximum, ...(after !== null && {after})}, signal)
    for (const session of page.items) {
      if (session.id === except || !activeSessionStatuses.some(status => status === session.status)) continue
      signal.throwIfAborted()
      try {await stop(session.id); requested++}
      catch (error) {
        signal.throwIfAborted()
        if (sessionInactive(error)) continue
        failed++
        report(session.id, error)
      }
    }
    after = page.next
  } while (after !== null)
  return {requested, failed}
}
