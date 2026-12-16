import {CommitRefused} from './store.ts'

// The tombstone also fences the original admission after its receipts expire.
export class HistoryExpired extends CommitRefused {
  readonly reason = 'HISTORY_EXPIRED'
  readonly scope: string | undefined
  constructor(scope?: string) {
    super('Session history has expired')
    this.scope = scope
  }
}
