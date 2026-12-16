import {setTimeout as delay} from 'node:timers/promises'
import {problemOf} from '../adapters/http/problem.ts'
import {activeSessionStatuses, sessionPageLimit, type Berry} from '../sdk/node/index.ts'
import {cliNotice, sessionTable} from './output.ts'
import {displaySessionId} from '../sdk/client/session-control.ts'
import {terminalMenu, type MenuItem, type MenuPage, type MenuScreen, type MenuView} from './terminal-menu.ts'

// Keep the selected session ID when an action changes the ordering of the list.
export async function manageSessions(client: Berry, current: string | undefined, open: (id: string) => Promise<void>, signal: AbortSignal, view?: MenuView) {
  let notice: string | undefined
  let limit = 1
  const marked = new Set<string>()
  const remove = (ids: readonly string[]): MenuPage => {
    // Releasing the session hosting this pane can close the manager.
    const targets = ids.filter(id => id !== current)
    if (current && targets.length < ids.length) targets.push(current)
    const title = targets.length === 1 ? 'Delete session ' + displaySessionId(targets[0]!) + '?' : 'Delete ' + targets.length + ' sessions?'
    return () => ({title, notice: 'Enter confirm choice  ·  Esc cancel', items: [
      {id: 'cancel', label: 'Cancel', action: () => undefined},
      {id: 'delete', label: 'Delete', action: async stop => {
        let deleted = 0, failure = ''
        for (const id of targets) {
          stop.throwIfAborted()
          try {
            await client.deleteSession(id, stop)
            deleted++
            marked.delete(id)
          } catch (error) {
            stop.throwIfAborted()
            if (problemOf(error).reason === 'SESSION_NOT_FOUND') marked.delete(id)
            else marked.add(id)
            if (!failure) failure = displaySessionId(id) + ' · ' + cliNotice(error)
          }
        }
        notice = 'Deleted ' + deleted + ' of ' + targets.length + (failure ? ' · ' + failure : '')
      }},
    ]})
  }
  const act = (operation: () => Promise<unknown>) => async () => {
    notice = undefined
    try {await operation()}
    catch (error) {signal.throwIfAborted(); notice = cliNotice(error)}
  }
  const page = (after?: string): MenuPage => async stop => {
    const load = async (): Promise<MenuScreen> => {
      limit = Math.min(sessionPageLimit.maximum, Math.max(limit, view?.rows || process.stderr.rows || 24))
      const result = await client.listSessions({sort: 'updated', limit, ...(after && {after})}, stop)
      const items: MenuItem[] = result.items.map(row => {
        const shortId = displaySessionId(row.id)
        const name = row.title || shortId
        const active = activeSessionStatuses.some(status => status === row.status)
        return {id: row.id, label: name, initial: row.id === current, action: act(() => open(row.id)),
          ...(active && {options: () => ({title: name, items: [{id: 'stop', label: 'Stop', action: act(() => client.stopSession(row.id, signal))}]})})}
      })
      if (result.next) items.push({id: 'more', label: 'More sessions', page: page(result.next)})
      return {title: 'Sessions', items, batch: {marked, remove}, table: width => sessionTable(result.items, width).split('\n'),
        notice: notice ?? 'Enter open  Ins mark  F8 delete  → actions  Esc close', next: async () => {await delay(1500, undefined, {signal: stop}); return load()}}
    }
    return load()
  }
  try {await terminalMenu(page(), signal, view, true)}
  catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
  }
}
