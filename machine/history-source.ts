import type {Reference} from './memory/reference.ts'

// Optional read-only contribution of an installed conversation owner. The owner
// retains its native identity, capture receipts, IO and cancellation semantics.
export type HistorySource = Readonly<{
  id: string
  identity: string
  list(cursor: Reference | undefined, signal: AbortSignal): Promise<Readonly<{
    items: readonly Readonly<{session: Reference; cwd: string; title?: string; updatedAt?: string}>[]
    cursor?: Reference
    supported: boolean
    complete: boolean
  }>>
  capture(session: Reference, signal: AbortSignal): Promise<Readonly<{transcript: Reference; coverage: string}>>
}>
