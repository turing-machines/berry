import type {Json} from '../memory/value.ts'
import {reference, type Reference} from '../memory/reference.ts'

export type Commit = Readonly<{
  version: 1
  machineId: string
  sequence: number
  previous: Reference | null
  events: readonly Json[]
  values: readonly Reference[]
}>

export type StoreBoundary = Readonly<{sequence: number; commit: string; hash: string}>
// The owners' folds as of a revision: a cache, never a second record. It
// applies only while the commit before that revision is the one it names.
export type Snapshot = Readonly<{revision: number; head: string; bytes: Uint8Array}>
export type ContentLocation = Readonly<{sequence: number; ref: string}>
export type StoreRecord = Readonly<{sequence: number; record: string}>
export const readBatchLimit = 32
export function validateReadBatch(locations: readonly ContentLocation[]): void {
  if (!Array.isArray(locations) || locations.length < 1 || locations.length > readBatchLimit) throw new Error('Invalid content read batch')
  for (const location of locations) {
    if (!Number.isSafeInteger(location.sequence) || location.sequence < 0) throw new Error('Invalid journal sequence')
    reference(location.ref)
  }
}
// An exclusive owner can erase a generation without hydrating its discarded
// values. This is an erasure capability, never an alternative restoration path.
export type ResetStore = Pick<Store, 'reset' | 'close'> & Readonly<{
  boundaries(): Promise<readonly StoreBoundary[]>
}>

export interface Store {
  // Return only the addressed physical blocks, in the requested order.
  // Missing records/values are undefined; a stored JSON null is the text "null".
  get(locations: readonly ContentLocation[]): Promise<readonly (string | undefined)[]>
  // Complete records with their page bodies, for copying or exporting.
  read(): AsyncIterable<string>
  // Journal entries after a sequence: each commit's envelope with the links of
  // the pages it introduced. Opening reads these; page bodies come from get().
  entries(after?: number, limit?: number): AsyncIterable<string>
  // The latest snapshot whose head is still the commit before its revision.
  loadSnapshot(): Promise<Snapshot | undefined>
  // Replace the snapshot. Its revision and head name an acknowledged commit.
  saveSnapshot(snapshot: Snapshot): Promise<void>
  // Restore a validated history into empty storage in one atomic publication.
  initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): Promise<void>
  // The sequence check and durable append are one transaction. An error may
  // mean the acknowledgement was lost; the caller must reopen before publishing.
  append(sequence: number, record: string): Promise<void>
  reset(sequence: number, record: string, retained?: readonly StoreRecord[]): Promise<void>
  close(): Promise<void>
}
