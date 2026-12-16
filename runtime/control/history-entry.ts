import {isReference} from '../memory/reference.ts'
import type {Value} from '../memory/value.ts'
import type {Outcome} from './outcome.ts'

export type HistoryEntry = Readonly<{position: string; thread: string; call: string; parent?: string | null; type: string; [key: string]: Value}>
export type ContentQuery = Readonly<{sessionId: string; position: string; ref: string}>
export const historyValueFields = ['content', 'input', 'instructions', 'tools', 'turns', 'notifications', 'epoch', 'proposals'] as const

// Child calls can emit without forwarding to the session's public ports.
export function primaryPort(entry: Readonly<{call: string; type: unknown}>, primary: string) {
  if (entry.call === primary && (entry.type === 'io.input' || entry.type === 'io.output')) return entry.type
}

// Admission and later port writes have distinct journal positions. Observers
// see both without submitting the admission value to the input port again.
export function primaryMessage(entry: HistoryEntry, primary: string) {
  const port = primaryPort(entry, primary)
  if (port) return {type: port === 'io.input' ? 'input' : 'output', field: 'content'} as const
  if (entry.call === primary && entry.type === 'call.input' && entry.input != null)
    return {type: 'input', field: 'input'} as const
}

// Only the projected field itself can be a link. Its published position
// authorizes one read. References inside the resulting value are user data.
export function historyValues(session: string, read: (query: ContentQuery) => Promise<Value>) {
  return (entry: HistoryEntry, field: typeof historyValueFields[number] | 'outcome.value') => {
    const value = field === 'outcome.value' ? (entry.outcome as Outcome | undefined)?.value : entry[field]
    if (value === undefined) throw new Error('History field is unavailable at this position')
    return isReference(value) ? read({sessionId: session, position: entry.position, ref: value.$ref}) : value
  }
}
