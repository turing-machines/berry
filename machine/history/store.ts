import type {Json} from '../memory/value.ts'
import type {Reference} from '../memory/memory.ts'

export type Commit = Readonly<{
  version: 1
  machineId: string
  sequence: number
  previous: Reference | null
  events: readonly Json[]
  values: readonly Reference[]
}>

export interface Store {
  // Return only the addressed value's canonical JSON from its accepted record.
  // Missing records/values are undefined; a stored JSON null is the text "null".
  get(sequence: number, ref: string): Promise<string | undefined>
  read(): AsyncIterable<string>
  // Restore a validated history into empty storage in one atomic publication.
  initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): Promise<void>
  // The sequence check and durable append are one transaction. An error may
  // mean the acknowledgement was lost; the caller must reopen before publishing.
  append(sequence: number, record: string): Promise<void>
  reset(sequence: number, record: string): Promise<void>
  close(): Promise<void>
}
