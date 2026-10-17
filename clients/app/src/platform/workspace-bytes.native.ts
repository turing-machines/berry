import {randomUUID} from 'expo-crypto'
import {File, Paths} from 'expo-file-system'
import type {WorkspaceRange} from '../../../../server/observations.ts'

export type WorkspaceBytes = Readonly<{file: Blob; url: string; release(): void}>

// A workspace file of any size joined from its parts into one cache file, as
// retained attachments are. Every part must come from the same file: one size
// and modification time.
export async function workspaceBytes(read: (offset: number) => Promise<WorkspaceRange>, _mediaType: string, signal: AbortSignal): Promise<WorkspaceBytes> {
  const file = new File(Paths.cache, `${randomUUID()}-workspace`)
  file.create()
  const handle = file.open()
  try {
    for (let offset = 0, first: WorkspaceRange | undefined; ;) {
      signal.throwIfAborted()
      const part = await read(offset)
      first ??= part
      if (part.size !== first.size || part.modified !== first.modified || part.offset !== offset) throw new Error('The file changed while it was read')
      const bytes = Uint8Array.from(atob(part.raw), character => character.charCodeAt(0))
      if (!bytes.length && offset < part.size) throw new Error('The file ended while it was read')
      handle.writeBytes(bytes)
      offset += bytes.length
      if (offset >= part.size) break
    }
  } catch (error) {handle.close(); if (file.exists) file.delete(); throw error}
  handle.close()
  return {file, url: file.uri, release: () => {if (file.exists) file.delete()}}
}
