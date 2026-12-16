import type {Admission, SessionEvent} from './protocol.ts'
import type {AttachmentEvent} from '../runtime/control/session/output.ts'

export function isSessionStream(value: unknown): value is AsyncIterable<SessionEvent> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === 'function'
}

// The runtime has accepted the command. Deliver its receipt even if opening
// the original output attachment subsequently fails or the observer leaves.
export async function* admittedOutput(accepted: Admission, open: () => Promise<AsyncIterable<AttachmentEvent>>): AsyncGenerator<SessionEvent> {
  yield {type: 'admitted', value: accepted}
  yield* await open()
}
