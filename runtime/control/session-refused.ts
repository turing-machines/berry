import {CommitRefused} from '../history/store.ts'
import type {Outcome} from './outcome.ts'

// Only these public session-state conflicts cross the mutation boundary.
// Storage diagnostics and internal journal details stay in raw CommitRefused.
export class SessionRefused extends CommitRefused {
  readonly reason: 'SESSION_FINISHED' | 'SESSION_ACTIVE' | 'SESSION_RELEASE_UNCONFIRMED' | 'CALL_NOT_CURRENT' | 'REQUEST_CONFLICT' | 'MODEL_UNAVAILABLE' | 'MODEL_AMBIGUOUS' | 'FORK_UNAVAILABLE' | 'RECORDING_UNAVAILABLE'

  constructor(message: string, reason: SessionRefused['reason'], options?: ErrorOptions) {
    super(message, options)
    this.reason = reason
  }

  static finished(status: Outcome['status']): SessionRefused {
    return new SessionRefused('This session has finished (' + status + '). Its input is closed. Start a new session to submit more work.', 'SESSION_FINISHED')
  }

  static fork(message: string): never {throw new SessionRefused(message, 'FORK_UNAVAILABLE')}

  static active(): SessionRefused {
    return new SessionRefused('This session still has active execution or recovery obligations.', 'SESSION_ACTIVE')
  }
}
