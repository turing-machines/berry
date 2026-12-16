import {problemBody, type Problem, type ProblemCode} from '../adapters/http/problem-body.ts'
import {ObservationRefused} from '../runtime/control/observation-refused.ts'
import {SessionRefused} from '../runtime/control/session-refused.ts'
import {HistoryExpired} from '../runtime/history/history-expired.ts'
import {CapacityExhausted} from '../runtime/history/store.ts'
import {CommitRefused} from '../runtime/history/store.ts'
import {PortClosed} from '../runtime/io/port.ts'
import {RetainedBindingUnavailable} from '../runtime/linking/retained-binding-unavailable.ts'
import {InvalidCallInput} from '../runtime/linking/invalid-call-input.ts'
import {PermissionDenied} from '../runtime/permissions/permissions.ts'

// Rejections of the public session contract carry the same problem on both wires.
export class SessionError extends Error {
  readonly code: ProblemCode
  readonly reason: string
  constructor(code: ProblemCode, message: string, reason = code.toUpperCase(), options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.reason = reason
  }

  get problem(): Problem {
    return problemBody('runtime', {code: this.code, reason: this.reason,
      message: this.message || 'The runtime declined the request. Check the session state before retrying and look up the request reference in the runtime log.'}).error
  }

  // Malformed wire commands keep their INVALID reason on both transports.
  // Only the validating owner's public detail passes through this boundary.
  static parse<V, T>(read: (value: V) => T, value: V, message: string): T {
    try {return read(value)} catch (error) {
      throw new SessionError('invalid', error instanceof InvalidCallInput ? error.message : message, undefined, {cause: error})
    }
  }

  // Keep the wire's invalid-request reply while the catalog validates and
  // accepts the query for both live and retained readers.
  static async query<T>(read: Promise<T>, message: string): Promise<T> {
    try {return await read}
    catch (error) {
      if (error instanceof InvalidCallInput) throw new SessionError('invalid', message + '. ' + error.message, undefined, {cause: error})
      throw error
    }
  }

  // Only classified failures carry their message to the caller. A transport
  // can choose its fallback when the engine supplied no public refusal.
  static from(error: unknown, fallback?: SessionError): SessionError {
    if (error instanceof SessionError) return error
    if (error instanceof InvalidCallInput) return new SessionError('invalid', error.message, InvalidCallInput.reason)
    if (error instanceof PermissionDenied) return new SessionError('authority', error.message || 'This connection has no grant for the requested operation.')
    if (error instanceof HistoryExpired) return new SessionError('absent', error.message, 'HISTORY_EXPIRED')
    if (error instanceof CapacityExhausted) return new SessionError('unavailable', error.message, undefined, {cause: error})
    if (error instanceof ObservationRefused)
      return new SessionError(error.reason === 'INVALID_POSITION' ? 'invalid' : error.reason === 'AUTHORITY' ? 'authority' : 'absent', error.message, error.reason)
    if (error instanceof RetainedBindingUnavailable) return new SessionError('conflict', error.message, error.reason)
    if (error instanceof SessionRefused)
      return new SessionError(error.reason === 'MODEL_UNAVAILABLE' || error.reason === 'MODEL_AMBIGUOUS' ? 'invalid' : 'conflict', error.message, error.reason)
    if (error instanceof PortClosed) return new SessionError('conflict', error.message, 'INPUT_CLOSED')
    if (error instanceof CommitRefused) return new SessionError('conflict', 'The runtime refused to commit this change. Read the current state before submitting another change. Ask the operator to look up the request reference for the storage diagnostic.', 'REJECTED')
    return fallback ?? new SessionError('internal', '')
  }
}
