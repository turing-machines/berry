import {borrowsInput} from '../../io/connection.ts'
export const activeSessionStatuses = ['ready', 'running', 'waiting', 'waiting-for-input'] as const

// Background internal maintenance (such as asynchronous context compaction)
// runs outside userland foreground work: it does not turn an idle session
// busy, is skipped by Esc turn interrupts, and outlives a completed child turn
// under its enclosing caller's lifetime so the next forked turn can adopt it.
export function isBackgroundMaintenance(state: Readonly<{background?: boolean; internal?: true}>): boolean {
  return Boolean(state.background && state.internal)
}

export function callActivity(id: string, status: string, state: {parent: string | null; binding: string;
  background?: boolean; internal?: true;
  retry?: unknown; suspension?: {wait: {operation: string; id?: string; io?: {input?: unknown}}} | null}) {
  const wait = state.suspension?.wait
  return {id, status, parent: state.parent, binding: state.binding, retrying: !!state.retry,
    maintenance: isBackgroundMaintenance(state),
    lendsInputTo: wait?.operation === 'call' && wait.io?.input ? wait.id : undefined}
}

type Activity = ReturnType<typeof callActivity>

// A private thread's empty input is not the session's input. Follow the same
// borrowing edges that deliver an accepted message to the waiting call.
export function sessionStatus(primary: Activity, calls: Iterable<Activity>): string {
  if (!activeSessionStatuses.some(status => status === primary.status)) return primary.status
  if (primary.status === 'running') return 'running'
  const children = new Map<string, Activity[]>()
  let ready = false
  for (const call of calls) {
    if (call.maintenance) continue
    if (call.status === 'running') return 'running'
    if (call.status === 'ready' && !call.retrying) ready = true
    if (call.parent !== null && (call.status === 'waiting' || call.status === 'waiting-for-input')) {
      const siblings = children.get(call.parent)
      if (siblings) siblings.push(call)
      else children.set(call.parent, [call])
    }
  }
  if (ready) return 'ready'
  const connected = [primary]
  for (const call of connected) {
    if (call.status === 'waiting-for-input') return 'waiting-for-input'
    const nested = children.get(call.id)
    if (!nested) continue
    children.delete(call.id)
    for (const child of nested) if (borrowsInput(child.binding, call.lendsInputTo === child.id)) connected.push(child)
  }
  return 'waiting'
}
