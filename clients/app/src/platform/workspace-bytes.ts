import type {WorkspaceRange} from '../../../../server/observations.ts'

export type WorkspaceBytes = Readonly<{file: Blob; url: string; release(): void}>

// A workspace file of any size joined from its parts. Each part becomes its own
// Blob, so the browser may keep the file on disk instead of in script memory.
// Every part must come from the same file: one size and modification time.
export async function workspaceBytes(read: (offset: number) => Promise<WorkspaceRange>, mediaType: string, signal: AbortSignal): Promise<WorkspaceBytes> {
  const parts: Blob[] = []
  for (let offset = 0, first: WorkspaceRange | undefined; ;) {
    signal.throwIfAborted()
    const part = await read(offset)
    first ??= part
    if (part.size !== first.size || part.modified !== first.modified || part.offset !== offset) throw new Error('The file changed while it was read')
    const bytes = Uint8Array.from(atob(part.raw), character => character.charCodeAt(0))
    if (!bytes.length && offset < part.size) throw new Error('The file ended while it was read')
    parts.push(new Blob([bytes]))
    offset += bytes.length
    if (offset >= part.size) break
  }
  const file = new Blob(parts, {type: mediaType}), url = URL.createObjectURL(file)
  return {file, url, release: () => URL.revokeObjectURL(url)}
}
