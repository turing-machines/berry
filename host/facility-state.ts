import {name} from '../runtime/history/name.ts'
import {History} from '../runtime/history/history.ts'
import {State} from '../runtime/history/state.ts'

// Facility names cannot address a Session or the host installation namespace.
export function facilityState(history: History, namespace: string): State {
  return new State(history, 'facility:' + encodeURIComponent(name(namespace)))
}
