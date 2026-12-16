export const archiveLimits = Object.freeze({entries: 2048, memberBytes: 64 * 1024 ** 2, names: 1024 * 1024,
  bytes: 64 * 1024 ** 2, milliseconds: 60000, resultBytes: 4 * 1024 ** 2})

export type ArchiveMember = Readonly<{name: string; bytes?: number; kind: 'file' | 'directory' | 'link' | 'special'; encrypted: boolean; source?: unknown}>
export type ArchiveEntry = Omit<ArchiveMember, 'source'> & Readonly<{index: number; readable: boolean}>
export type ArchiveChange = Readonly<{index: number; name?: string; bytes?: Uint8Array; remove?: true}>
export type ArchiveAddition = Readonly<{name: string; bytes: Uint8Array}>

// A decoder owns its vendor handles. The shared Archive owns admission and
// ordinal identity; callers never turn entry names into filesystem authority.
export interface ArchiveReader {
  entries(): AsyncIterable<ArchiveMember>
  read(entry: ArchiveMember, output: WritableStream<Uint8Array>, password?: string, signal?: AbortSignal): Promise<void | {password: true}>
  write(entries: readonly ArchiveMember[], changes: ReadonlyMap<number, ArchiveChange>, additions: readonly ArchiveAddition[],
    output: WritableStream<Uint8Array>): Promise<void>
  close(): void | Promise<void>
}
