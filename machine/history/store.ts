export interface Store {
  read(): Iterable<string>
  // The sequence check and durable append are one transaction. An error may
  // mean the acknowledgement was lost; the caller must reopen before publishing.
  append(sequence: number, record: string): void
  reset(sequence: number, record: string): void
  close(): void
}
