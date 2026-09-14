import { constants, type Stats } from "node:fs"
import { lstat, open } from "node:fs/promises"

/** Read exactly an observed regular file version. Owners admit its size before
 * calling; this function owns the handle and the bounded physical read. */
export async function readFileSnapshot(path: string, observed: Stats): Promise<Uint8Array> {
  const size = observed.size
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`filesystem value is no longer a file: ${path}`)
  const matches = (now: Stats): boolean => now.isFile() && now.size === size && now.dev === observed.dev && now.ino === observed.ino && now.mtimeMs === observed.mtimeMs && now.ctimeMs === observed.ctimeMs
  if (!matches(stat)) throw new Error(`filesystem file changed before reading: ${path}`)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!matches(await handle.stat())) throw new Error(`filesystem file changed before reading: ${path}`)
    const bytes = new Uint8Array(size)
    let at = 0
    while (at < size) {
      const { bytesRead } = await handle.read(bytes, at, Math.min(256 * 1024, size - at), at)
      if (!bytesRead) throw new Error(`filesystem file changed while reading: ${path}`)
      at += bytesRead
    }
    const extra = await handle.read(new Uint8Array(1), 0, 1, size)
    if (extra.bytesRead || !matches(await handle.stat())) throw new Error(`filesystem file changed while reading: ${path}`)
    return bytes
  } finally { await handle.close() }
}
